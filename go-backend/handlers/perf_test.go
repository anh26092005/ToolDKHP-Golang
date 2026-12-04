package handlers

import (
	"dkhp-backend/services"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
)

func TestProxyHandlerRetriesIdempotentGETNotPOST(t *testing.T) {
	gin.SetMode(gin.TestMode)
	t.Setenv("UPSTREAM_RETRY_MAX", "2")
	t.Setenv("UPSTREAM_RETRY_BASE_MS", "10")
	t.Setenv("UPSTREAM_RETRY_MAX_MS", "20")

	previous := services.DefaultClient
	t.Cleanup(func() { services.DefaultClient = previous })

	var getCalls atomic.Int32
	services.DefaultClient = &http.Client{Transport: testTransport(func(r *http.Request) (*http.Response, error) {
		n := getCalls.Add(1)
		if n == 1 {
			return &http.Response{StatusCode: http.StatusServiceUnavailable, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(`{"ok":false}`))}, nil
		}
		return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(`{"ok":true}`))}, nil
	})}

	wGet := httptest.NewRecorder()
	cGet, _ := gin.CreateTestContext(wGet)
	cGet.Request = httptest.NewRequest(http.MethodGet, "/api/dkhp/getDot", nil)
	ProxyHandler(cGet)
	if wGet.Code != http.StatusOK || getCalls.Load() != 2 {
		t.Fatalf("GET should retry once and recover: code=%d calls=%d", wGet.Code, getCalls.Load())
	}

	var postCalls atomic.Int32
	services.DefaultClient = &http.Client{Transport: testTransport(func(r *http.Request) (*http.Response, error) {
		postCalls.Add(1)
		return &http.Response{StatusCode: http.StatusServiceUnavailable, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(`{"ok":false}`))}, nil
	})}

	wPost := httptest.NewRecorder()
	cPost, _ := gin.CreateTestContext(wPost)
	cPost.Request = httptest.NewRequest(http.MethodPost, "/api/dkhp/dangKy", strings.NewReader(`{}`))
	ProxyHandler(cPost)
	if wPost.Code != http.StatusServiceUnavailable || postCalls.Load() != 1 {
		t.Fatalf("POST must not retry: code=%d calls=%d", wPost.Code, postCalls.Load())
	}
}

func TestGetValidateDrainsBodyAndReturnsValid(t *testing.T) {
	gin.SetMode(gin.TestMode)
	previous := services.DefaultClient
	t.Cleanup(func() { services.DefaultClient = previous })

	var bodyRead atomic.Bool
	var bodyClosed atomic.Bool
	services.DefaultClient = &http.Client{Transport: testTransport(func(r *http.Request) (*http.Response, error) {
		return &http.Response{
			StatusCode: http.StatusOK,
			Header:     make(http.Header),
			Body: &trackingReadCloser{
				Reader: strings.NewReader(`{"success":true,"data":[]}`),
				onRead: func() { bodyRead.Store(true) },
				onClose: func() {
					bodyClosed.Store(true)
				},
			},
		}, nil
	})}

	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequest(http.MethodGet, "/api/user/validate", nil)
	c.Request.Header.Set("Authorization", "Bearer valid-token")
	GetValidate(c)

	if w.Code != http.StatusOK || !strings.Contains(w.Body.String(), `"success":true`) {
		t.Fatalf("unexpected validate response: %d %s", w.Code, w.Body.String())
	}
	if !bodyRead.Load() || !bodyClosed.Load() {
		t.Fatalf("expected response body to be read and closed: read=%v closed=%v", bodyRead.Load(), bodyClosed.Load())
	}
}

type trackingReadCloser struct {
	io.Reader
	onRead  func()
	onClose func()
}

func (t *trackingReadCloser) Read(p []byte) (int, error) {
	if t.onRead != nil {
		t.onRead()
	}
	return t.Reader.Read(p)
}

func (t *trackingReadCloser) Close() error {
	if t.onClose != nil {
		t.onClose()
	}
	return nil
}

func BenchmarkViewLogsTimezoneBeforeAfter(b *testing.B) {
	timestamps := make([]string, 500)
	now := time.Now().UTC()
	for i := range timestamps {
		timestamps[i] = now.Add(time.Duration(i) * time.Second).Format(time.RFC3339Nano)
	}

	b.Run("Before_LoadLocationPerLog_500", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			for _, ts := range timestamps {
				t, _ := time.Parse(time.RFC3339Nano, ts)
				loc, _ := time.LoadLocation("Asia/Ho_Chi_Minh")
				_ = t.In(loc).Format("15:04:05")
			}
		}
	})

	b.Run("After_CachedLocation_500", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			for _, ts := range timestamps {
				t, _ := time.Parse(time.RFC3339Nano, ts)
				_ = t.In(hcmLocation).Format("15:04:05")
			}
		}
	})
}
