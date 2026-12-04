package services

import (
	"bytes"
	"context"
	"crypto/rand"
	"dkhp-backend/config"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

var (
	// ErrTurnstileKeyMissing xảy ra khi server chưa cấu hình key cho dịch vụ giải Turnstile.
	ErrTurnstileKeyMissing = errors.New("chưa cấu hình API key giải Turnstile (PEAK_API_KEY hoặc SOLVERCF_CLIENT_KEY)")

	// ErrTurnstileSolve xảy ra khi dịch vụ giải không trả được token.
	ErrTurnstileSolve = errors.New("không giải được Turnstile")
)

const captchaAlphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"

// SolverCF trả token kèm userAgent; Cloudflare có thể kiểm tra token phải khớp
// User-Agent đã dùng để giải. Peak chỉ trả token nên UserAgent để trống.
type TurnstileSolution struct {
	Token     string
	UserAgent string
}

// solverCFPollInterval tách riêng để test có thể rút ngắn thời gian chờ.
var solverCFPollInterval = 1500 * time.Millisecond

// FakeCaptcha sinh chuỗi random 32 ký tự giống generateFakeCaptcha của Portal.
// Server Portal bỏ qua giá trị này; nó chỉ cần đúng định dạng query param.
func FakeCaptcha() string {
	const length = 32
	buffer := make([]byte, length)
	_, _ = rand.Read(buffer)
	result := make([]byte, length)
	for i, b := range buffer {
		result[i] = captchaAlphabet[int(b)%len(captchaAlphabet)]
	}
	return string(result)
}

type peakSolveRequest struct {
	TaskType string `json:"task_type"`
	Sitekey  string `json:"sitekey"`
	URL      string `json:"url"`
	Proxy    string `json:"proxy,omitempty"`
	Action   string `json:"action,omitempty"`
	Cdata    string `json:"cdata,omitempty"`
}

type peakSolveResponse struct {
	Success bool   `json:"success"`
	Error   string `json:"error"`
	Message string `json:"message"`
	Token   string `json:"token"`
	Data    struct {
		Token string `json:"token"`
	} `json:"data"`
}

// SolveTurnstile gọi dịch vụ đang chọn (Peak hoặc SolverCF) để lấy token mới.
// Mỗi token chỉ dùng được một lần, nên hàm này luôn giải mới cho mỗi lần login.
func SolveTurnstile(ctx context.Context) (TurnstileSolution, error) {
	if config.TurnstileProvider() == "solvercf" {
		return solveSolverCF(ctx)
	}
	return solvePeak(ctx)
}

func solvePeak(ctx context.Context) (TurnstileSolution, error) {
	apiKey := config.PeakAPIKey()
	if apiKey == "" {
		return TurnstileSolution{}, ErrTurnstileKeyMissing
	}

	payload := peakSolveRequest{
		TaskType: "turnstiletask",
		Sitekey:  config.TurnstileSitekey(),
		URL:      config.TurnstilePageURL(),
		Proxy:    config.PeakProxy(),
		Action:   config.TurnstileAction(),
		Cdata:    config.TurnstileCdata(),
	}
	encoded, err := json.Marshal(payload)
	if err != nil {
		return TurnstileSolution{}, fmt.Errorf("%w: %v", ErrTurnstileSolve, err)
	}

	timeout := config.PeakTimeout()
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	client := &http.Client{
		Transport: newTurnstileTransport(),
		Timeout:   timeout,
	}

	var lastErr error
	for attempt := 0; attempt < 2; attempt++ {
		if ctx.Err() != nil {
			break
		}

		req, err := http.NewRequestWithContext(ctx, http.MethodPost, config.PeakSolveURL(), bytes.NewReader(encoded))
		if err != nil {
			lastErr = err
			break
		}
		req.Header.Set("X-API-Key", apiKey)
		req.Header.Set("Accept", "application/json")
		req.Header.Set("Content-Type", "application/json")

		response, err := client.Do(req)
		if err != nil {
			lastErr = err
		} else {
			body, readErr := io.ReadAll(io.LimitReader(response.Body, 1<<20))
			response.Body.Close()
			if readErr != nil {
				lastErr = readErr
			} else if response.StatusCode < 200 || response.StatusCode >= 300 {
				lastErr = fmt.Errorf("Peak HTTP %d: %s", response.StatusCode, strings.TrimSpace(string(body)))
				// 4xx (sai key/hết credit) không nên retry.
				if response.StatusCode < 500 {
					break
				}
			} else {
				var result peakSolveResponse
				if err := json.Unmarshal(body, &result); err != nil {
					lastErr = fmt.Errorf("Peak trả JSON không hợp lệ: %w", err)
					break
				}
				token := result.Data.Token
				if token == "" {
					token = result.Token
				}
				if result.Success && token != "" {
					return TurnstileSolution{Token: token}, nil
				}
				message := result.Error
				if message == "" {
					message = result.Message
				}
				if message == "" {
					message = "Peak trả success=false"
				}
				lastErr = errors.New(message)
			}
		}

		if attempt == 0 {
			select {
			case <-time.After(time.Second):
			case <-ctx.Done():
			}
		}
	}

	if lastErr == nil {
		lastErr = errors.New("không có phản hồi từ Peak")
	}
	return TurnstileSolution{}, fmt.Errorf("%w: %v", ErrTurnstileSolve, lastErr)
}

type solverCFTask struct {
	Type       string `json:"type"`
	WebsiteURL string `json:"websiteUrl"`
	WebsiteKey string `json:"websiteKey"`
	Proxy      string `json:"proxy,omitempty"`
}

type solverCFCreateRequest struct {
	ClientKey string       `json:"clientKey"`
	Task      solverCFTask `json:"task"`
}

type solverCFCreateResponse struct {
	ErrorID          int    `json:"errorId"`
	ErrorCode        string `json:"errorCode"`
	ErrorDescription string `json:"errorDescription"`
	TaskID           string `json:"taskId"`
	Status           string `json:"status"`
}

type solverCFResultResponse struct {
	ErrorID          int    `json:"errorId"`
	ErrorCode        string `json:"errorCode"`
	ErrorDescription string `json:"errorDescription"`
	Status           string `json:"status"`
	Solution         struct {
		Token     string `json:"token"`
		UserAgent string `json:"userAgent"`
	} `json:"solution"`
}

func solveSolverCF(ctx context.Context) (TurnstileSolution, error) {
	clientKey := config.SolverCFClientKey()
	if clientKey == "" {
		return TurnstileSolution{}, ErrTurnstileKeyMissing
	}

	timeout := config.SolverCFTimeout()
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	client := &http.Client{
		Transport: newTurnstileTransport(),
		Timeout:   timeout,
	}
	baseURL := config.SolverCFBaseURL()

	createPayload := solverCFCreateRequest{
		ClientKey: clientKey,
		Task: solverCFTask{
			Type:       "TurnstileTask",
			WebsiteURL: config.TurnstilePageURL(),
			WebsiteKey: config.TurnstileSitekey(),
			Proxy:      config.SolverCFProxy(),
		},
	}
	encoded, err := json.Marshal(createPayload)
	if err != nil {
		return TurnstileSolution{}, fmt.Errorf("%w: %v", ErrTurnstileSolve, err)
	}

	createURL := baseURL + "/token/extension/createTask"
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, createURL, bytes.NewReader(encoded))
	if err != nil {
		return TurnstileSolution{}, fmt.Errorf("%w: %v", ErrTurnstileSolve, err)
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Content-Type", "application/json")

	response, err := client.Do(req)
	if err != nil {
		return TurnstileSolution{}, fmt.Errorf("%w: SolverCF createTask: %v", ErrTurnstileSolve, err)
	}
	body, readErr := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	response.Body.Close()
	if readErr != nil {
		return TurnstileSolution{}, fmt.Errorf("%w: SolverCF createTask: %v", ErrTurnstileSolve, readErr)
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return TurnstileSolution{}, fmt.Errorf("%w: SolverCF HTTP %d: %s", ErrTurnstileSolve, response.StatusCode, strings.TrimSpace(string(body)))
	}

	var created solverCFCreateResponse
	if err := json.Unmarshal(body, &created); err != nil {
		return TurnstileSolution{}, fmt.Errorf("%w: SolverCF trả JSON không hợp lệ: %v", ErrTurnstileSolve, err)
	}
	if created.ErrorID != 0 || created.TaskID == "" {
		return TurnstileSolution{}, fmt.Errorf("%w: %s", ErrTurnstileSolve, solverCFError(created.ErrorCode, created.ErrorDescription))
	}

	resultURL := baseURL + "/token/extension/getTaskResult"
	var lastErr error
	ticker := time.NewTicker(solverCFPollInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			if lastErr != nil {
				return TurnstileSolution{}, fmt.Errorf("%w: SolverCF timeout: %v", ErrTurnstileSolve, lastErr)
			}
			return TurnstileSolution{}, fmt.Errorf("%w: SolverCF timeout", ErrTurnstileSolve)
		case <-ticker.C:
		}

		resultPayload, _ := json.Marshal(map[string]string{
			"clientKey": clientKey,
			"taskId":    created.TaskID,
		})
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, resultURL, bytes.NewReader(resultPayload))
		if err != nil {
			lastErr = err
			continue
		}
		req.Header.Set("Accept", "application/json")
		req.Header.Set("Content-Type", "application/json")

		response, err := client.Do(req)
		if err != nil {
			lastErr = err
			continue
		}
		body, readErr := io.ReadAll(io.LimitReader(response.Body, 1<<20))
		response.Body.Close()
		if readErr != nil {
			lastErr = readErr
			continue
		}
		if response.StatusCode < 200 || response.StatusCode >= 300 {
			lastErr = fmt.Errorf("SolverCF HTTP %d: %s", response.StatusCode, strings.TrimSpace(string(body)))
			continue
		}

		var result solverCFResultResponse
		if err := json.Unmarshal(body, &result); err != nil {
			lastErr = fmt.Errorf("SolverCF trả JSON không hợp lệ: %w", err)
			continue
		}
		if result.ErrorID != 0 {
			return TurnstileSolution{}, fmt.Errorf("%w: %s", ErrTurnstileSolve, solverCFError(result.ErrorCode, result.ErrorDescription))
		}

		switch result.Status {
		case "ready", "success":
			if result.Solution.Token == "" {
				lastErr = errors.New("SolverCF báo ready nhưng thiếu token")
				continue
			}
			return TurnstileSolution{
				Token:     result.Solution.Token,
				UserAgent: result.Solution.UserAgent,
			}, nil
		case "failed", "expired":
			return TurnstileSolution{}, fmt.Errorf("%w: SolverCF task %s", ErrTurnstileSolve, result.Status)
		}
	}
}

func solverCFError(code, description string) string {
	if description != "" {
		return description
	}
	if code != "" {
		return code
	}
	return "SolverCF trả lỗi không xác định"
}

// newTurnstileTransport clone transport mặc định để không dính timeout 15s
// của client Portal (dịch vụ giải có thể cần 30-60 giây).
func newTurnstileTransport() *http.Transport {
	if base, ok := http.DefaultTransport.(*http.Transport); ok {
		return base.Clone()
	}
	return &http.Transport{}
}
