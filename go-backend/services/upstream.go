package services

import (
	"context"
	"dkhp-backend/config"
	"errors"
	"io"
	"math/rand"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
)

// RetryConfig cấu hình retry + exponential backoff có jitter cho các request idempotent.
type RetryConfig struct {
	MaxRetries  int
	BaseBackoff time.Duration
	MaxBackoff  time.Duration
}

// DefaultRetryConfig đọc cấu hình retry từ biến môi trường (hoặc dùng mặc định an toàn).
//   - UPSTREAM_RETRY_MAX: số lần thử lại tối đa (mặc định 2, tối đa 5)
//   - UPSTREAM_RETRY_BASE_MS: backoff khởi đầu theo ms (mặc định 150ms)
//   - UPSTREAM_RETRY_MAX_MS: trần backoff theo ms (mặc định 1000ms)
func DefaultRetryConfig() RetryConfig {
	cfg := RetryConfig{
		MaxRetries:  2,
		BaseBackoff: 150 * time.Millisecond,
		MaxBackoff:  1000 * time.Millisecond,
	}
	if raw := strings.TrimSpace(os.Getenv("UPSTREAM_RETRY_MAX")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n >= 0 && n <= 5 {
			cfg.MaxRetries = n
		}
	}
	if raw := strings.TrimSpace(os.Getenv("UPSTREAM_RETRY_BASE_MS")); raw != "" {
		if ms, err := strconv.Atoi(raw); err == nil && ms >= 10 && ms <= 5000 {
			cfg.BaseBackoff = time.Duration(ms) * time.Millisecond
		}
	}
	if raw := strings.TrimSpace(os.Getenv("UPSTREAM_RETRY_MAX_MS")); raw != "" {
		if ms, err := strconv.Atoi(raw); err == nil && ms >= 50 && ms <= 15000 {
			cfg.MaxBackoff = time.Duration(ms) * time.Millisecond
		}
	}
	if cfg.MaxBackoff < cfg.BaseBackoff {
		cfg.MaxBackoff = cfg.BaseBackoff
	}
	return cfg
}

// IsIdempotentMethod trả về true chỉ với các HTTP method an toàn để tự động retry.
func IsIdempotentMethod(method string) bool {
	switch strings.ToUpper(strings.TrimSpace(method)) {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		return true
	default:
		return false
	}
}

func isRetryableStatus(status int) bool {
	switch status {
	case http.StatusRequestTimeout,
		http.StatusTooManyRequests,
		http.StatusInternalServerError,
		http.StatusBadGateway,
		http.StatusServiceUnavailable,
		http.StatusGatewayTimeout:
		return true
	default:
		return false
	}
}

// DrainAndClose đọc hết (giới hạn 1MB) rồi đóng body để trả kết nối về HTTP keep-alive pool.
func DrainAndClose(body io.ReadCloser) {
	if body == nil {
		return
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(body, 1<<20))
	_ = body.Close()
}

// UpstreamResult chứa kết quả response đã đọc xong body (an toàn cho connection reuse).
type UpstreamResult struct {
	StatusCode int
	Header     http.Header
	Body       []byte
}

// DoUpstream thực thi HTTP call đến upstream với:
// - context.WithTimeout cho mỗi attempt (tránh treo request)
// - đọc trọn body và đóng body đúng cách (tái sử dụng kết nối keep-alive)
// - retry + exponential backoff có jitter chỉ cho các method idempotent (GET/HEAD/OPTIONS)
// - tự động ghi nhận upstream_ms vào RequestTiming nếu đang bật
func DoUpstream(
	ctx context.Context,
	client *http.Client,
	timeout time.Duration,
	retryCfg RetryConfig,
	buildReq func(attemptCtx context.Context) (*http.Request, error),
) (*UpstreamResult, error) {
	if client == nil {
		client = DefaultClient
	}
	if timeout <= 0 {
		timeout = config.RequestTimeout
	}

	tracker := TimingFromContext(ctx)
	maxAttempts := 1 + max(retryCfg.MaxRetries, 0)

	var lastErr error
	var lastResult *UpstreamResult

	for attempt := 0; attempt < maxAttempts; attempt++ {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}

		attemptCtx, cancel := context.WithTimeout(ctx, timeout)
		req, err := buildReq(attemptCtx)
		if err != nil {
			cancel()
			return nil, err
		}

		idempotent := IsIdempotentMethod(req.Method)
		start := time.Now()
		resp, doErr := client.Do(req)
		if doErr != nil {
			tracker.AddUpstream(time.Since(start))
			cancel()
			lastErr = doErr
			if !idempotent || errors.Is(ctx.Err(), context.Canceled) || attempt+1 >= maxAttempts {
				return nil, doErr
			}
			if !WaitContext(ctx, backoffWithJitter(retryCfg, attempt, 0)) {
				return nil, ctx.Err()
			}
			continue
		}

		body, readErr := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		tracker.AddUpstream(time.Since(start))
		cancel()

		if readErr != nil {
			lastErr = readErr
			if !idempotent || errors.Is(ctx.Err(), context.Canceled) || attempt+1 >= maxAttempts {
				return nil, readErr
			}
			if !WaitContext(ctx, backoffWithJitter(retryCfg, attempt, 0)) {
				return nil, ctx.Err()
			}
			continue
		}

		result := &UpstreamResult{
			StatusCode: resp.StatusCode,
			Header:     resp.Header.Clone(),
			Body:       body,
		}
		if idempotent && isRetryableStatus(resp.StatusCode) && attempt+1 < maxAttempts {
			lastResult = result
			retryAfter := parseRetryAfter(resp.Header.Get("Retry-After"))
			if !WaitContext(ctx, backoffWithJitter(retryCfg, attempt, retryAfter)) {
				return nil, ctx.Err()
			}
			continue
		}
		return result, nil
	}

	if lastResult != nil {
		return lastResult, nil
	}
	return nil, lastErr
}

func backoffWithJitter(cfg RetryConfig, attempt int, retryAfter time.Duration) time.Duration {
	base := cfg.BaseBackoff
	if base <= 0 {
		base = 100 * time.Millisecond
	}
	maxDelay := cfg.MaxBackoff
	if maxDelay < base {
		maxDelay = base
	}
	delay := base << min(attempt, 6)
	if delay > maxDelay {
		delay = maxDelay
	}
	// Full/equal jitter: [delay/2, delay]
	half := delay / 2
	if half > 0 {
		delay = half + time.Duration(rand.Int63n(int64(half)+1))
	}
	if retryAfter > delay {
		if retryAfter > maxDelay {
			return maxDelay
		}
		return retryAfter
	}
	return delay
}

func parseRetryAfter(raw string) time.Duration {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return 0
	}
	if seconds, err := strconv.Atoi(raw); err == nil && seconds > 0 {
		return time.Duration(min(seconds, 60)) * time.Second
	}
	if until, err := http.ParseTime(raw); err == nil {
		if d := time.Until(until); d > 0 {
			return min(d, time.Minute)
		}
	}
	return 0
}
