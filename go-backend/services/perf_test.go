package services

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

func TestDoUpstreamRetriesIdempotentGETAndRecovers(t *testing.T) {
	var attempts atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := attempts.Add(1)
		if n < 3 {
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte(`{"error":"busy"}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer srv.Close()

	cfg := RetryConfig{
		MaxRetries:  2,
		BaseBackoff: 10 * time.Millisecond,
		MaxBackoff:  30 * time.Millisecond,
	}
	res, err := DoUpstream(context.Background(), srv.Client(), 2*time.Second, cfg, func(ctx context.Context) (*http.Request, error) {
		return http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/items", nil)
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if res.StatusCode != http.StatusOK || attempts.Load() != 3 {
		t.Fatalf("status=%d attempts=%d, want 200 and 3 attempts", res.StatusCode, attempts.Load())
	}
}

func TestDoUpstreamDoesNotRetryNonIdempotentPOST(t *testing.T) {
	var attempts atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempts.Add(1)
		w.WriteHeader(http.StatusServiceUnavailable)
		_, _ = w.Write([]byte(`{"error":"busy"}`))
	}))
	defer srv.Close()

	cfg := RetryConfig{
		MaxRetries:  3,
		BaseBackoff: 10 * time.Millisecond,
		MaxBackoff:  30 * time.Millisecond,
	}
	res, err := DoUpstream(context.Background(), srv.Client(), 2*time.Second, cfg, func(ctx context.Context) (*http.Request, error) {
		return http.NewRequestWithContext(ctx, http.MethodPost, srv.URL+"/submit", strings.NewReader(`{}`))
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if res.StatusCode != http.StatusServiceUnavailable || attempts.Load() != 1 {
		t.Fatalf("POST must not be retried: status=%d attempts=%d", res.StatusCode, attempts.Load())
	}
}

func TestDoUpstreamEnforcesPerAttemptTimeout(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-time.After(500 * time.Millisecond):
			w.WriteHeader(http.StatusOK)
		case <-r.Context().Done():
		}
	}))
	defer srv.Close()

	start := time.Now()
	_, err := DoUpstream(context.Background(), srv.Client(), 60*time.Millisecond, RetryConfig{MaxRetries: 0}, func(ctx context.Context) (*http.Request, error) {
		return http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/slow", nil)
	})
	elapsed := time.Since(start)
	if err == nil {
		t.Fatal("expected timeout error, got nil")
	}
	if elapsed > 300*time.Millisecond {
		t.Fatalf("timeout took too long: %v", elapsed)
	}
}

func TestRunParallelPreservesOrderAndRespectsWorkerLimit(t *testing.T) {
	var inFlight atomic.Int32
	var maxSeen atomic.Int32

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cur := inFlight.Add(1)
		for {
			prev := maxSeen.Load()
			if cur <= prev || maxSeen.CompareAndSwap(prev, cur) {
				break
			}
		}
		defer inFlight.Add(-1)
		time.Sleep(25 * time.Millisecond)
		_, _ = w.Write([]byte("item-" + r.URL.Query().Get("id")))
	}))
	defer srv.Close()

	items := []int{0, 1, 2, 3, 4, 5, 6, 7}
	client := srv.Client()

	start := time.Now()
	results, err := RunParallel(context.Background(), items, 4, func(ctx context.Context, id int) (string, error) {
		res, err := DoUpstream(ctx, client, 2*time.Second, RetryConfig{MaxRetries: 0}, func(attemptCtx context.Context) (*http.Request, error) {
			return http.NewRequestWithContext(attemptCtx, http.MethodGet, fmt.Sprintf("%s?id=%d", srv.URL, id), nil)
		})
		if err != nil {
			return "", err
		}
		return string(res.Body), nil
	})
	elapsed := time.Since(start)

	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(results) != len(items) {
		t.Fatalf("got %d results, want %d", len(results), len(items))
	}
	for i, got := range results {
		want := fmt.Sprintf("item-%d", i)
		if got != want {
			t.Fatalf("results[%d] = %q, want %q", i, got, want)
		}
	}
	if maxSeen.Load() > 4 {
		t.Fatalf("max concurrency = %d, want <= 4", maxSeen.Load())
	}
	if elapsed >= 180*time.Millisecond {
		t.Fatalf("expected parallel speedup (<180ms for 8x25ms with 4 workers), got %v", elapsed)
	}
}

func TestRunParallelCancelsOnErrorWithoutGoroutineLeak(t *testing.T) {
	before := runtime.NumGoroutine()
	sentinel := errors.New("boom")

	_, err := RunParallel(context.Background(), []int{1, 2, 3, 4, 5, 6}, 3, func(ctx context.Context, v int) (int, error) {
		if v == 2 {
			return 0, sentinel
		}
		select {
		case <-time.After(2 * time.Second):
			return v, nil
		case <-ctx.Done():
			return 0, ctx.Err()
		}
	})
	if !errors.Is(err, sentinel) {
		t.Fatalf("got err %v, want %v", err, sentinel)
	}

	time.Sleep(20 * time.Millisecond)
	after := runtime.NumGoroutine()
	if after > before+2 {
		t.Fatalf("possible goroutine leak: before=%d after=%d", before, after)
	}
}

func TestTimingMiddlewareOffByDefaultAndStructuredWhenEnabled(t *testing.T) {
	gin.SetMode(gin.TestMode)

	var disabledBuf bytes.Buffer
	rOff := gin.New()
	rOff.Use(NewTimingMiddleware(&disabledBuf, func() bool { return false }))
	rOff.GET("/api/ping", func(c *gin.Context) {
		c.String(http.StatusOK, "pong")
	})
	wOff := httptest.NewRecorder()
	rOff.ServeHTTP(wOff, httptest.NewRequest(http.MethodGet, "/api/ping", nil))
	if disabledBuf.Len() != 0 {
		t.Fatalf("expected no log output when disabled, got: %s", disabledBuf.String())
	}

	var enabledBuf bytes.Buffer
	rOn := gin.New()
	rOn.Use(NewTimingMiddleware(&enabledBuf, func() bool { return true }))
	rOn.GET("/api/ping", func(c *gin.Context) {
		tracker := TimingFromContext(c.Request.Context())
		tracker.AddUpstream(5 * time.Millisecond)
		tracker.AddJSON(1 * time.Millisecond)
		c.String(http.StatusOK, "pong")
	})
	wOn := httptest.NewRecorder()
	rOn.ServeHTTP(wOn, httptest.NewRequest(http.MethodGet, "/api/ping", nil))

	var entry map[string]interface{}
	if err := json.Unmarshal(enabledBuf.Bytes(), &entry); err != nil {
		t.Fatalf("expected valid JSON timing log, got %q: %v", enabledBuf.String(), err)
	}
	if entry["msg"] != "http_request_timing" || entry["route_type"] != "api" || entry["path"] != "/api/ping" {
		t.Fatalf("unexpected log fields: %v", entry)
	}
	if up, ok := entry["upstream_ms"].(float64); !ok || up < 5.0 {
		t.Fatalf("expected upstream_ms >= 5.0, got %v", entry["upstream_ms"])
	}
	if jm, ok := entry["json_ms"].(float64); !ok || jm < 1.0 {
		t.Fatalf("expected json_ms >= 1.0, got %v", entry["json_ms"])
	}
}

func TestDrainAndCloseReusesHTTPConnection(t *testing.T) {
	var newConns atomic.Int32
	payload := strings.Repeat("x", 4096)

	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(payload))
	}))
	srv.Config.ConnState = func(_ net.Conn, state http.ConnState) {
		if state == http.StateNew {
			newConns.Add(1)
		}
	}
	srv.Start()
	defer srv.Close()

	client := &http.Client{
		Transport: &http.Transport{
			MaxIdleConns:        10,
			MaxIdleConnsPerHost: 10,
			IdleConnTimeout:     30 * time.Second,
		},
	}

	// Trước tối ưu: đóng body mà không drain sẽ phá kết nối keep-alive
	newConns.Store(0)
	for i := 0; i < 5; i++ {
		resp, err := client.Get(srv.URL)
		if err != nil {
			t.Fatal(err)
		}
		_ = resp.Body.Close()
	}
	connsWithoutDrain := newConns.Load()

	// Sau tối ưu: DrainAndClose giữ kết nối keep-alive tái sử dụng
	client.CloseIdleConnections()
	newConns.Store(0)
	for i := 0; i < 5; i++ {
		resp, err := client.Get(srv.URL)
		if err != nil {
			t.Fatal(err)
		}
		DrainAndClose(resp.Body)
	}
	connsWithDrain := newConns.Load()

	t.Logf("TCP connections for 5 requests: without_drain=%d, with_drain=%d", connsWithoutDrain, connsWithDrain)
	if connsWithDrain != 1 {
		t.Fatalf("expected 1 reused connection with DrainAndClose, got %d", connsWithDrain)
	}
	if connsWithoutDrain <= connsWithDrain {
		t.Fatalf("expected more connections without drain (%d) than with drain (%d)", connsWithoutDrain, connsWithDrain)
	}
}

func BenchmarkSequentialVsParallelUpstream(b *testing.B) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		time.Sleep(15 * time.Millisecond)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer srv.Close()

	client := &http.Client{
		Transport: &http.Transport{
			MaxIdleConns:        64,
			MaxIdleConnsPerHost: 64,
			IdleConnTimeout:     30 * time.Second,
		},
	}
	items := []int{0, 1, 2, 3, 4, 5}

	b.Run("Before_Sequential_6Calls", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			for range items {
				res, err := DoUpstream(context.Background(), client, 2*time.Second, RetryConfig{MaxRetries: 0}, func(ctx context.Context) (*http.Request, error) {
					return http.NewRequestWithContext(ctx, http.MethodGet, srv.URL, nil)
				})
				if err != nil || res.StatusCode != 200 {
					b.Fatal(err)
				}
			}
		}
	})

	b.Run("After_Parallel_6Calls_6Workers", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			_, err := RunParallel(context.Background(), items, 6, func(ctx context.Context, _ int) (int, error) {
				res, err := DoUpstream(ctx, client, 2*time.Second, RetryConfig{MaxRetries: 0}, func(attemptCtx context.Context) (*http.Request, error) {
					return http.NewRequestWithContext(attemptCtx, http.MethodGet, srv.URL, nil)
				})
				if err != nil {
					return 0, err
				}
				return res.StatusCode, nil
			})
			if err != nil {
				b.Fatal(err)
			}
		}
	})
}
