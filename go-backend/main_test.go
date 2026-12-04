package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestRemovedAdminAndKeyRoutes(t *testing.T) {
	router := setupRouter()
	for _, path := range []string{"/admin.html", "/api/keys/validate", "/api/keys/admin/login"} {
		response := httptest.NewRecorder()
		router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, path, nil))
		if response.Code != http.StatusNotFound {
			t.Errorf("%s: got status %d, want 404", path, response.Code)
		}
	}
}

func TestStaticAssetsSetCacheControlHeader(t *testing.T) {
	router := setupRouter()
	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/css/style.css", nil))
	if response.Code != http.StatusOK {
		t.Fatalf("expected 200 for /css/style.css, got %d", response.Code)
	}
	if got := response.Header().Get("Cache-Control"); got != "public, max-age=3600" {
		t.Fatalf("Cache-Control = %q, want %q", got, "public, max-age=3600")
	}
}
