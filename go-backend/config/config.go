// Package config chứa các hằng số cấu hình cho ứng dụng ĐKHP
package config

import (
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

const (
	// PortalBaseURL là URL gốc của API Portal trường UT
	PortalBaseURL = "https://portal.ut.edu.vn/api/v1"

	// PortalOrigin dùng cho header Origin khi proxy request
	PortalOrigin = "https://portal.ut.edu.vn"

	// RequestTimeout là thời gian tối đa cho mỗi HTTP request proxy
	RequestTimeout = 15 * time.Second

	// DefaultPort là port mặc định khi không có biến môi trường PORT
	DefaultPort = 3000

	// UserAgent giả lập trình duyệt Chrome cho các request proxy
	UserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"

	// Turnstile của Portal UT (lấy từ bundle JS của portal.ut.edu.vn)
	DefaultTurnstileSitekey = "0x4AAAAAAGd32OKhCqk1NV_D"
	DefaultTurnstilePageURL = "https://portal.ut.edu.vn/"
	DefaultPeakSolveURL     = "https://api.peak.fo/solve"
	DefaultSolverCFBaseURL  = "https://solvercf.com"
)

// TurnstileProvider chọn dịch vụ giải Turnstile: "peak" hoặc "solvercf".
// Nếu không đặt TURNSTILE_PROVIDER, tự dùng SolverCF khi có SOLVERCF_CLIENT_KEY,
// ngược lại dùng Peak.
func TurnstileProvider() string {
	provider := strings.ToLower(strings.TrimSpace(os.Getenv("TURNSTILE_PROVIDER")))
	switch provider {
	case "peak", "solvercf":
		return provider
	}
	if SolverCFClientKey() != "" {
		return "solvercf"
	}
	return "peak"
}

// TurnstileConfigured cho biết đã có key cho dịch vụ giải Turnstile đang chọn chưa.
func TurnstileConfigured() bool {
	if TurnstileProvider() == "solvercf" {
		return SolverCFClientKey() != ""
	}
	return PeakAPIKey() != ""
}

// SolverCFClientKey là client key lấy tại solvercf.com/dashboard.
func SolverCFClientKey() string {
	return strings.TrimSpace(os.Getenv("SOLVERCF_CLIENT_KEY"))
}

// SolverCFBaseURL cho phép đổi endpoint SolverCF (hữu ích khi test).
func SolverCFBaseURL() string {
	value := strings.TrimSpace(os.Getenv("SOLVERCF_BASE_URL"))
	if value == "" {
		return DefaultSolverCFBaseURL
	}
	return strings.TrimRight(value, "/")
}

// SolverCFTimeout là thời gian tối đa chờ SolverCF giải Turnstile.
// Mặc định 90 giây; override bằng SOLVERCF_TIMEOUT_SECONDS.
func SolverCFTimeout() time.Duration {
	raw := strings.TrimSpace(os.Getenv("SOLVERCF_TIMEOUT_SECONDS"))
	if raw == "" {
		return 90 * time.Second
	}
	seconds, err := strconv.Atoi(raw)
	if err != nil || seconds < 5 || seconds > 300 {
		return 90 * time.Second
	}
	return time.Duration(seconds) * time.Second
}

// SolverCFProxy là proxy tùy chọn truyền cho SolverCF.
// Định dạng của SolverCF: host:port hoặc host:port:user:pass.
func SolverCFProxy() string {
	return strings.TrimSpace(os.Getenv("SOLVERCF_PROXY"))
}

// TurnstileLoginProxy trả về proxy URL cho request login.
// Khi dùng SolverCF, SOLVERCF_PROXY (host:port[:user:pass]) được chuyển sang URL
// để request login đi cùng IP với lúc giải token.
func TurnstileLoginProxy() string {
	if TurnstileProvider() == "solvercf" {
		if raw := SolverCFProxy(); raw != "" {
			return solverCFProxyURL(raw)
		}
	}
	return PeakProxy()
}

func solverCFProxyURL(raw string) string {
	if strings.Contains(raw, "://") {
		return raw
	}
	parts := strings.Split(raw, ":")
	switch len(parts) {
	case 2:
		return "http://" + raw
	case 4:
		return "http://" + url.QueryEscape(parts[2]) + ":" + url.QueryEscape(parts[3]) + "@" + parts[0] + ":" + parts[1]
	default:
		return raw
	}
}

// PeakAPIKey trả về key Peak (pk_...) từ biến môi trường.
// Đây là key dùng để giải Turnstile; không commit key vào repo.
func PeakAPIKey() string {
	return strings.TrimSpace(os.Getenv("PEAK_API_KEY"))
}

// TurnstileSitekey cho phép override sitekey khi Portal đổi widget.
func TurnstileSitekey() string {
	if value := strings.TrimSpace(os.Getenv("TURNSTILE_SITEKEY")); value != "" {
		return value
	}
	return DefaultTurnstileSitekey
}

// TurnstilePageURL là URL trang chứa widget Turnstile.
func TurnstilePageURL() string {
	if value := strings.TrimSpace(os.Getenv("TURNSTILE_PAGE_URL")); value != "" {
		return value
	}
	return DefaultTurnstilePageURL
}

// PeakSolveURL cho phép đổi endpoint Peak (hữu ích khi test).
func PeakSolveURL() string {
	if value := strings.TrimSpace(os.Getenv("PEAK_SOLVE_URL")); value != "" {
		return value
	}
	return DefaultPeakSolveURL
}

// PeakProxy là proxy tùy chọn truyền cho Peak khi giải Turnstile.
func PeakProxy() string {
	return strings.TrimSpace(os.Getenv("PEAK_PROXY"))
}

// TurnstileAction là action tùy chọn của widget (nếu Portal dùng).
func TurnstileAction() string {
	return strings.TrimSpace(os.Getenv("TURNSTILE_ACTION"))
}

// TurnstileCdata là cdata tùy chọn của widget (nếu Portal dùng).
func TurnstileCdata() string {
	return strings.TrimSpace(os.Getenv("TURNSTILE_CDATA"))
}

// PeakTimeout là thời gian tối đa chờ Peak giải Turnstile.
// Mặc định 90 giây; override bằng PEAK_TIMEOUT_SECONDS.
func PeakTimeout() time.Duration {
	raw := strings.TrimSpace(os.Getenv("PEAK_TIMEOUT_SECONDS"))
	if raw == "" {
		return 90 * time.Second
	}
	seconds, err := strconv.Atoi(raw)
	if err != nil || seconds < 5 || seconds > 300 {
		return 90 * time.Second
	}
	return time.Duration(seconds) * time.Second
}
