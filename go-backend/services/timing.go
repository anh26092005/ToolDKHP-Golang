package services

import (
	"context"
	"io"
	"log/slog"
	"os"
	"strings"
	"sync/atomic"
	"time"

	"github.com/gin-gonic/gin"
)

type timingContextKey struct{}

// RequestTiming ghi nhận thời gian từng giai đoạn trong 1 HTTP request.
type RequestTiming struct {
	upstreamNs atomic.Int64
	jsonNs     atomic.Int64
}

// AddUpstream cộng dồn thời gian gọi upstream (ns).
func (t *RequestTiming) AddUpstream(d time.Duration) {
	if t != nil {
		t.upstreamNs.Add(int64(d))
	}
}

// AddJSON cộng dồn thời gian encode/decode JSON (ns).
func (t *RequestTiming) AddJSON(d time.Duration) {
	if t != nil {
		t.jsonNs.Add(int64(d))
	}
}

// UpstreamDuration trả về tổng thời gian gọi upstream.
func (t *RequestTiming) UpstreamDuration() time.Duration {
	if t == nil {
		return 0
	}
	return time.Duration(t.upstreamNs.Load())
}

// JSONDuration trả về tổng thời gian xử lý JSON.
func (t *RequestTiming) JSONDuration() time.Duration {
	if t == nil {
		return 0
	}
	return time.Duration(t.jsonNs.Load())
}

// WithRequestTiming gắn bộ đếm timing vào context.
func WithRequestTiming(ctx context.Context) (context.Context, *RequestTiming) {
	tracker := &RequestTiming{}
	return context.WithValue(ctx, timingContextKey{}, tracker), tracker
}

// TimingFromContext lấy bộ đếm timing từ context (có thể nil khi tắt).
func TimingFromContext(ctx context.Context) *RequestTiming {
	if ctx == nil {
		return nil
	}
	tracker, _ := ctx.Value(timingContextKey{}).(*RequestTiming)
	return tracker
}

// TimingEnabled kiểm tra biến môi trường ENABLE_TIMING_LOG (mặc định tắt).
func TimingEnabled() bool {
	val := strings.TrimSpace(os.Getenv("ENABLE_TIMING_LOG"))
	return val == "1" || strings.EqualFold(val, "true")
}

// TimingMiddleware đo độ trễ tổng, upstream, JSON và static asset bằng log/slog.
// Mặc định không ghi log (chỉ hoạt động khi ENABLE_TIMING_LOG=1 hoặc true).
func TimingMiddleware() gin.HandlerFunc {
	return NewTimingMiddleware(os.Stdout, TimingEnabled)
}

// NewTimingMiddleware cho phép inject writer và điều kiện bật/tắt để test.
func NewTimingMiddleware(out io.Writer, enabled func() bool) gin.HandlerFunc {
	logger := slog.New(slog.NewJSONHandler(out, &slog.HandlerOptions{
		Level: slog.LevelInfo,
	}))
	return func(c *gin.Context) {
		if enabled == nil || !enabled() {
			c.Next()
			return
		}

		start := time.Now()
		ctx, tracker := WithRequestTiming(c.Request.Context())
		c.Request = c.Request.WithContext(ctx)

		c.Next()

		total := time.Since(start)
		path := c.Request.URL.Path
		routeType := classifyRoute(path)

		logger.Info("http_request_timing",
			slog.String("method", c.Request.Method),
			slog.String("path", path),
			slog.String("route_type", routeType),
			slog.Int("status", c.Writer.Status()),
			slog.Float64("total_ms", float64(total.Microseconds())/1000.0),
			slog.Float64("upstream_ms", float64(tracker.UpstreamDuration().Microseconds())/1000.0),
			slog.Float64("json_ms", float64(tracker.JSONDuration().Microseconds())/1000.0),
			slog.Int("bytes", max(c.Writer.Size(), 0)),
		)
	}
}

func classifyRoute(path string) string {
	switch {
	case strings.HasPrefix(path, "/css/"),
		strings.HasPrefix(path, "/js/"),
		strings.HasPrefix(path, "/images/"):
		return "static"
	case strings.HasPrefix(path, "/api/"):
		return "api"
	default:
		return "page"
	}
}
