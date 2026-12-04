package config

import "testing"

func TestSolverCFProxyURL(t *testing.T) {
	cases := map[string]string{
		"1.2.3.4:8080":                  "http://1.2.3.4:8080",
		"1.2.3.4:8080:user:pass":        "http://user:pass@1.2.3.4:8080",
		"http://user:pass@1.2.3.4:8080": "http://user:pass@1.2.3.4:8080",
	}
	for input, want := range cases {
		if got := solverCFProxyURL(input); got != want {
			t.Fatalf("solverCFProxyURL(%q) = %q, want %q", input, got, want)
		}
	}
}
