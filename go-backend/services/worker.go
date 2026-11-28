// Package services - Auto DKHP Worker Engine
package services

import (
	"context"
	"dkhp-backend/models"
	"errors"
	"fmt"
	"math/rand"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"
)

var (
	reStudentAlreadyReg = regexp.MustCompile(`(?i)(?:bạn|sinh viên)\s+đã\s+đăng\s+ký\s+(?:học phần|môn học|môn|lớp)`)
	reSubjectAlreadyReg = regexp.MustCompile(`(?i)(?:học phần|môn học|lớp học phần|môn|lớp)(?:\s+này)?\s+đã\s+(?:được\s+)?đăng\s+ký\b`)
	reDoneSubjectReg    = regexp.MustCompile(`(?i)đã\s+đăng\s+ký\s+(?:học phần|môn học|lớp học phần|lớp|môn)(?:\s+này)?\b`)
	reDuplicateSubject  = regexp.MustCompile(`(?i)trùng\s+(?:mã\s+)?(?:học phần|môn học)\b`)
	reAlreadyRegistered = regexp.MustCompile(`(?i)\balready\s+registered\b`)
)

// IsCourseAlreadyRegistered kiểm tra xem thông báo từ Portal có xác nhận môn/lớp đã được đăng ký rồi hay không.
// Các lỗi tạm thời/nghiệp vụ như "Lớp học phần không cho phép đăng ký", "Lớp đã đầy", "Trùng lịch"... trả về false để tiếp tục spam.
func IsCourseAlreadyRegistered(message string) bool {
	msg := strings.ToLower(strings.TrimSpace(message))
	if msg == "" {
		return false
	}
	excluded := []string{
		"không cho phép", "chưa cho phép", "không được phép", "không thể",
		"không hợp lệ", "không tồn tại", "không tìm thấy",
		"chưa mở", "chưa đến", "ngoài thời gian", "hết thời gian", "hết hạn", "đóng đăng ký", "bị khóa", "đã khóa",
		"đã đầy", "đủ sĩ số", "đủ số lượng", "hết chỗ", "hết slot", "vượt quá", "quá số tín chỉ", "tối đa", "tối thiểu",
		"trùng lịch", "trùng tiết", "trùng thời khóa biểu", "trùng tkb", "trùng ca", "trùng giờ", "xung đột",
		"tiên quyết", "học trước", "song hành", "chưa đăng ký", "hủy đăng ký", "quá tải",
	}
	for _, term := range excluded {
		if strings.Contains(msg, term) {
			return false
		}
	}
	return strings.Contains(msg, "đã được đăng ký") ||
		strings.Contains(msg, "đã có trong danh sách đăng ký") ||
		strings.Contains(msg, "đã tồn tại trong danh sách đăng ký") ||
		strings.Contains(msg, "đã nằm trong danh sách đăng ký") ||
		reStudentAlreadyReg.MatchString(msg) ||
		reSubjectAlreadyReg.MatchString(msg) ||
		reDoneSubjectReg.MatchString(msg) ||
		reDuplicateSubject.MatchString(msg) ||
		reAlreadyRegistered.MatchString(msg)
}

var AutoRegisterSessions sync.Map // map[string]*models.AutoRegisterSession

func registrationClient(session *models.AutoRegisterSession) *http.Client {
	if session.ProxyURL != "" {
		client, err := NewHTTPClientWithProxy(session.ProxyURL)
		if err == nil {
			session.AddLog("🔒 Đang dùng Proxy riêng cho phiên đăng ký.", "info")
			return client
		}
		session.AddLog("❌ Cấu hình Proxy không hợp lệ; dùng kết nối trực tiếp.", "error")
	}
	return DefaultClient
}

func StartAutoRegistration(session *models.AutoRegisterSession) {
	ctx := session.RunContext()
	client := registrationClient(session)
	go runAutoRegistrationWorker(ctx, client, session)
}

func ScheduleAutoRegistration(session *models.AutoRegisterSession, targetTime string) {
	ctx := session.RunContext()
	client := registrationClient(session)
	go func() {
		offset := SyncTimeOffsetContext(ctx, client)
		wait, err := CalculateWaitDuration(targetTime, offset)
		if err != nil {
			session.AddLog("❌ Giờ hẹn không hợp lệ.", "error")
			session.Finish("finished", nil)
			return
		}
		session.AddLog(fmt.Sprintf("⏳ Đang chờ giờ hẹn (còn %.1fs; đã bù lệch giờ).", wait.Seconds()), "info")
		if !WaitContext(ctx, wait) {
			return
		}
		session.Mu.Lock()
		if session.Active {
			session.Status = "running"
		}
		session.Mu.Unlock()
		runAutoRegistrationWorker(ctx, client, session)
	}()
}

func runAutoRegistrationWorker(ctx context.Context, client *http.Client, session *models.AutoRegisterSession) {
	defer session.Finish("finished", nil)
	portal := newPortalSession(client, session.Token, session.Credentials, func(token string) {
		session.Mu.Lock()
		session.Token = token
		session.Mu.Unlock()
	}, session.AddLog)
	base := "/dkhp/dangKyLopHocPhan"
	if session.Type == "extra" {
		base = "/dkhpdk/dangKyLopHocPhan"
	}
	session.AddLog("🚀 Bắt đầu ĐKHP ngầm liên tục. Chỉ dừng khi môn học đăng ký thành công hoặc đã được đăng ký (hoặc khi người dùng bấm Dừng).", "info")
	for iteration := 1; ctx.Err() == nil; iteration++ {
		session.Mu.Lock()
		batch := append([]string(nil), session.PendingClassIDs...)
		session.Mu.Unlock()
		if len(batch) == 0 {
			return
		}
		session.AddLog(fmt.Sprintf("===== Vòng spam #%d (còn %d lớp đang chờ) =====", iteration, len(batch)), "info")
		for _, classID := range batch {
			if ctx.Err() != nil {
				return
			}
			session.Mu.Lock()
			pending := contains(session.PendingClassIDs, classID)
			session.Mu.Unlock()
			if !pending {
				continue
			}
			session.AddLog(fmt.Sprintf("🔄 Đang đăng ký lớp %s (mỗi yêu cầu tối đa 15 giây)...", classID), "info")
			response, err := portal.Do(ctx, http.MethodPost, base+"?idLopHocPhan="+url.QueryEscape(classID), nil)
			if err != nil {
				if errors.Is(err, ErrAuthenticationRequired) {
					session.AddLog("❌ "+err.Error(), "error")
					session.Finish("auth_required", map[string]interface{}{"message": err.Error()})
				}
				return
			}
			message := getStringField(response.Data, "message", "Portal chưa xác nhận thành công")
			alreadyReg := !response.Success() && IsCourseAlreadyRegistered(message)
			if !response.Success() && !alreadyReg {
				session.AddLog(fmt.Sprintf("❌ Lớp %s: %s", classID, message), "error")
				continue
			}
			session.Mu.Lock()
			if !session.Active {
				session.Mu.Unlock()
				return
			}
			if !contains(session.SuccessfulClassIDs, classID) {
				session.SuccessfulClassIDs = append(session.SuccessfulClassIDs, classID)
			}
			removed := removeSiblingClasses(session, classID)
			session.PendingClassIDs = removeFromSlice(session.PendingClassIDs, classID)
			finished := len(session.PendingClassIDs) == 0
			successful := append([]string(nil), session.SuccessfulClassIDs...)
			session.Mu.Unlock()
			if alreadyReg {
				session.AddLog(fmt.Sprintf("✅ Lớp %s: %s (Môn học đã được đăng ký — dừng spam môn này)", classID, message), "success")
			} else {
				session.AddLog(fmt.Sprintf("✅ THÀNH CÔNG lớp %s: %s", classID, message), "success")
			}
			if removed != "" {
				session.AddLog(removed, "success")
			}
			if finished {
				session.AddLog("🎉 ĐÃ HOÀN TẤT ĐĂNG KÝ TẤT CẢ CÁC MÔN HỌC!", "success")
				session.Finish("finished", map[string]interface{}{"successfulClassIds": successful})
				return
			}
		}
		minimum := max(session.Delay, 1)
		maximum := max(session.DelayMax, minimum)
		delay := time.Duration(minimum+rand.Intn(maximum-minimum+1)) * time.Millisecond
		if !WaitContext(ctx, delay) {
			return
		}
	}
}

// Must be called with session.Mu held.
func removeSiblingClasses(session *models.AutoRegisterSession, classID string) string {
	for _, group := range session.CourseGroups {
		ids := toStringSlice(group.ClassIDs)
		if len(ids) <= 1 || !contains(ids, classID) {
			continue
		}
		session.PendingClassIDs = removeMultipleFromSlice(session.PendingClassIDs, ids)
		name := group.TenHocPhan
		if name == "" {
			name = group.MaHocPhan
		}
		return fmt.Sprintf("🎉 Môn [%s] đã vào lớp %s; loại %d lớp dự phòng khỏi hàng đợi.", name, classID, len(ids)-1)
	}
	return ""
}

func toStringSlice(values []interface{}) []string {
	result := make([]string, len(values))
	for i, value := range values {
		result[i] = fmt.Sprint(value)
	}
	return result
}

func contains(values []string, item string) bool {
	for _, value := range values {
		if value == item {
			return true
		}
	}
	return false
}

func removeFromSlice(values []string, item string) []string {
	return removeMultipleFromSlice(values, []string{item})
}

func removeMultipleFromSlice(values, items []string) []string {
	result := make([]string, 0, len(values))
	for _, value := range values {
		if !contains(items, value) {
			result = append(result, value)
		}
	}
	return result
}

func getStringField(data map[string]interface{}, key, fallback string) string {
	if value, ok := data[key].(string); ok && value != "" {
		return value
	}
	return fallback
}
