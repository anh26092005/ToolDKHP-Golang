package config

import (
	"os"
	"strings"
)

// init nạp file .env cục bộ (nếu có) mà không ghi đè biến môi trường thật.
// File .env đã nằm trong .gitignore; không commit key vào repo.
func init() {
	// Khi chạy `go run main.go` trong go-backend: ./.env
	// Khi chạy exe từ thư mục gốc repo: ./go-backend/.env
	for _, path := range []string{".env", "go-backend/.env"} {
		loadDotEnv(path)
	}
}

func loadDotEnv(path string) {
	content, err := os.ReadFile(path)
	if err != nil {
		return
	}
	for _, rawLine := range strings.Split(string(content), "\n") {
		line := strings.TrimSpace(rawLine)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		line = strings.TrimPrefix(line, "export ")
		key, value, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		key = strings.TrimSpace(key)
		if key == "" || os.Getenv(key) != "" {
			continue
		}
		_ = os.Setenv(key, strings.Trim(strings.TrimSpace(value), `"'`))
	}
}
