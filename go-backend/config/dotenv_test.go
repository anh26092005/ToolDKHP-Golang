package config

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLoadDotEnv(t *testing.T) {
	path := filepath.Join(t.TempDir(), ".env")
	content := "# comment\n" +
		"DKHP_TEST_KEY=abc\n" +
		"export DKHP_TEST_QUOTED=\"xyz\"\n" +
		"DKHP_TEST_EXISTING=from-file\n"
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}

	t.Setenv("DKHP_TEST_KEY", "")
	t.Setenv("DKHP_TEST_QUOTED", "")
	t.Setenv("DKHP_TEST_EXISTING", "keep")
	loadDotEnv(path)

	if got := os.Getenv("DKHP_TEST_KEY"); got != "abc" {
		t.Fatalf("DKHP_TEST_KEY = %q, want abc", got)
	}
	if got := os.Getenv("DKHP_TEST_QUOTED"); got != "xyz" {
		t.Fatalf("DKHP_TEST_QUOTED = %q, want xyz", got)
	}
	if got := os.Getenv("DKHP_TEST_EXISTING"); got != "keep" {
		t.Fatalf("existing env was overwritten: %q", got)
	}
}
