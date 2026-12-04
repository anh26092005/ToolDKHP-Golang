package services

import (
	"context"
	"dkhp-backend/models"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func httptestJSONServer(t *testing.T, handler http.Handler) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	return server
}

func TestFakeCaptchaFormat(t *testing.T) {
	value := FakeCaptcha()
	if len(value) != 32 {
		t.Fatalf("FakeCaptcha length = %d, want 32", len(value))
	}
	for _, char := range value {
		if !strings.ContainsRune(captchaAlphabet, char) {
			t.Fatalf("FakeCaptcha contains invalid character %q", char)
		}
	}
	if FakeCaptcha() == FakeCaptcha() {
		t.Fatal("FakeCaptcha should not repeat")
	}
}

func TestSolveTurnstileWithoutKey(t *testing.T) {
	t.Setenv("PEAK_API_KEY", "")
	t.Setenv("SOLVERCF_CLIENT_KEY", "")
	t.Setenv("TURNSTILE_PROVIDER", "")
	if _, err := SolveTurnstile(context.Background()); !errors.Is(err, ErrTurnstileKeyMissing) {
		t.Fatalf("expected ErrTurnstileKeyMissing, got %v", err)
	}
}

func TestSolveTurnstileSuccess(t *testing.T) {
	type capturedRequest struct {
		APIKey  string
		Payload map[string]interface{}
	}
	captured := make(chan capturedRequest, 1)
	server := httptestJSONServer(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload map[string]interface{}
		if r.Method != http.MethodPost {
			t.Errorf("method = %s, want POST", r.Method)
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Errorf("decode payload: %v", err)
		}
		captured <- capturedRequest{APIKey: r.Header.Get("X-API-Key"), Payload: payload}
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"success":true,"data":{"token":"1.TEST.TOKEN"}}`)
	}))

	t.Setenv("PEAK_API_KEY", "pk_test")
	t.Setenv("PEAK_SOLVE_URL", server.URL)
	t.Setenv("PEAK_PROXY", "")
	t.Setenv("TURNSTILE_PROVIDER", "peak")

	solution, err := SolveTurnstile(context.Background())
	if err != nil {
		t.Fatalf("SolveTurnstile: %v", err)
	}
	if solution.Token != "1.TEST.TOKEN" {
		t.Fatalf("token = %q", solution.Token)
	}
	received := <-captured
	if received.APIKey != "pk_test" {
		t.Fatalf("X-API-Key = %q", received.APIKey)
	}
	if received.Payload["task_type"] != "turnstiletask" {
		t.Fatalf("task_type = %v", received.Payload["task_type"])
	}
	if received.Payload["sitekey"] == "" || received.Payload["url"] == "" {
		t.Fatalf("missing sitekey/url: %v", received.Payload)
	}
}

func TestSolveTurnstilePeakError(t *testing.T) {
	server := httptestJSONServer(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"success":false,"error":"invalid api key"}`)
	}))
	t.Setenv("PEAK_API_KEY", "pk_bad")
	t.Setenv("PEAK_SOLVE_URL", server.URL)
	t.Setenv("TURNSTILE_PROVIDER", "peak")

	_, err := SolveTurnstile(context.Background())
	if !errors.Is(err, ErrTurnstileSolve) {
		t.Fatalf("expected ErrTurnstileSolve, got %v", err)
	}
	if !strings.Contains(err.Error(), "invalid api key") {
		t.Fatalf("error should include Peak message: %v", err)
	}
}

func TestRequestPortalLoginSendsTurnstile(t *testing.T) {
	solveServer := httptestJSONServer(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"success":true,"data":{"token":"1.REQUEST.TOKEN"}}`)
	}))
	t.Setenv("PEAK_API_KEY", "pk_test")
	t.Setenv("PEAK_SOLVE_URL", solveServer.URL)
	t.Setenv("TURNSTILE_PROVIDER", "peak")

	var portalRequest *http.Request
	client := &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		portalRequest = r
		return reply(200, `{"success":true,"token":"jwt"}`), nil
	})}

	response, err := RequestPortal(context.Background(), client, http.MethodPost, "/user/login",
		&models.Credentials{Username: "student", Password: "test-only"}, "")
	if err != nil || !response.Success() {
		t.Fatalf("RequestPortal: response=%v err=%v", response, err)
	}
	if portalRequest.Header.Get("X-Turnstile-Token") != "1.REQUEST.TOKEN" {
		t.Fatalf("missing Turnstile header: %q", portalRequest.Header.Get("X-Turnstile-Token"))
	}
	if got := portalRequest.URL.Query().Get("g-recaptcha-response"); len(got) != 32 {
		t.Fatalf("g-recaptcha-response = %q (length %d)", got, len(got))
	}
}

func setFastSolverCFPoll(t *testing.T) {
	t.Helper()
	previous := solverCFPollInterval
	solverCFPollInterval = 10 * time.Millisecond
	t.Cleanup(func() { solverCFPollInterval = previous })
}

func TestSolveTurnstileSolverCFSuccess(t *testing.T) {
	setFastSolverCFPoll(t)
	var createCalls, resultCalls int32
	server := httptestJSONServer(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/token/extension/createTask":
			atomic.AddInt32(&createCalls, 1)
			var payload map[string]interface{}
			if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
				t.Errorf("decode create payload: %v", err)
			}
			if payload["clientKey"] != "ck_test" {
				t.Errorf("clientKey = %v", payload["clientKey"])
			}
			task, _ := payload["task"].(map[string]interface{})
			if task["type"] != "TurnstileTask" || task["websiteUrl"] == "" || task["websiteKey"] == "" {
				t.Errorf("task payload = %v", task)
			}
			io.WriteString(w, `{"errorId":0,"taskId":"task-1","status":"created"}`)
		case "/token/extension/getTaskResult":
			if atomic.AddInt32(&resultCalls, 1) == 1 {
				io.WriteString(w, `{"errorId":0,"status":"processing"}`)
				return
			}
			io.WriteString(w, `{"errorId":0,"status":"ready","solution":{"token":"1.SOLVER.TOKEN","userAgent":"UA-SOLVER"}}`)
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
		}
	}))

	t.Setenv("TURNSTILE_PROVIDER", "solvercf")
	t.Setenv("SOLVERCF_CLIENT_KEY", "ck_test")
	t.Setenv("SOLVERCF_BASE_URL", server.URL)
	t.Setenv("SOLVERCF_TIMEOUT_SECONDS", "10")
	t.Setenv("SOLVERCF_PROXY", "")

	solution, err := SolveTurnstile(context.Background())
	if err != nil {
		t.Fatalf("SolveTurnstile: %v", err)
	}
	if solution.Token != "1.SOLVER.TOKEN" || solution.UserAgent != "UA-SOLVER" {
		t.Fatalf("solution = %+v", solution)
	}
	if atomic.LoadInt32(&createCalls) != 1 || atomic.LoadInt32(&resultCalls) < 2 {
		t.Fatalf("createCalls=%d resultCalls=%d", createCalls, resultCalls)
	}
}

func TestSolveTurnstileSolverCFError(t *testing.T) {
	server := httptestJSONServer(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		io.WriteString(w, `{"errorId":1,"errorCode":"insufficient_balance","errorDescription":"insufficient balance"}`)
	}))
	t.Setenv("TURNSTILE_PROVIDER", "solvercf")
	t.Setenv("SOLVERCF_CLIENT_KEY", "ck_test")
	t.Setenv("SOLVERCF_BASE_URL", server.URL)
	t.Setenv("SOLVERCF_TIMEOUT_SECONDS", "10")

	_, err := SolveTurnstile(context.Background())
	if !errors.Is(err, ErrTurnstileSolve) {
		t.Fatalf("expected ErrTurnstileSolve, got %v", err)
	}
	if !strings.Contains(err.Error(), "insufficient balance") {
		t.Fatalf("error should include SolverCF message: %v", err)
	}
}

func TestRequestPortalLoginUsesSolverCFUserAgent(t *testing.T) {
	setFastSolverCFPoll(t)
	solveServer := httptestJSONServer(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.URL.Path == "/token/extension/createTask" {
			io.WriteString(w, `{"errorId":0,"taskId":"task-2","status":"created"}`)
			return
		}
		io.WriteString(w, `{"errorId":0,"status":"ready","solution":{"token":"1.SOLVER.REQUEST","userAgent":"UA-SOLVER-REQUEST"}}`)
	}))
	t.Setenv("TURNSTILE_PROVIDER", "solvercf")
	t.Setenv("SOLVERCF_CLIENT_KEY", "ck_test")
	t.Setenv("SOLVERCF_BASE_URL", solveServer.URL)
	t.Setenv("SOLVERCF_TIMEOUT_SECONDS", "10")
	t.Setenv("PEAK_PROXY", "")

	var portalRequest *http.Request
	client := &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		portalRequest = r
		return reply(200, `{"success":true,"token":"jwt"}`), nil
	})}

	response, err := RequestPortal(context.Background(), client, http.MethodPost, "/user/login",
		&models.Credentials{Username: "student", Password: "test-only"}, "")
	if err != nil || !response.Success() {
		t.Fatalf("RequestPortal: response=%v err=%v", response, err)
	}
	if portalRequest.Header.Get("X-Turnstile-Token") != "1.SOLVER.REQUEST" {
		t.Fatalf("missing Turnstile header: %q", portalRequest.Header.Get("X-Turnstile-Token"))
	}
	if portalRequest.Header.Get("User-Agent") != "UA-SOLVER-REQUEST" {
		t.Fatalf("User-Agent = %q", portalRequest.Header.Get("User-Agent"))
	}
}
