package storage

import (
	"crypto/rand"
	"encoding/binary"
	"fmt"
	"path/filepath"
	"strings"
	"time"
)

const crockfordLower = "0123456789abcdefghjkmnpqrstvwxyz"

var allowedVideoExtensions = map[string]struct{}{
	".mp4":  {},
	".mkv":  {},
	".webm": {},
	".mov":  {},
	".m4v":  {},
	".avi":  {},
	".ts":   {},
	".m2ts": {},
	".flv":  {},
	".wmv":  {},
	".ogv":  {},
	".3gp":  {},
}

// NewOpaqueID generates a 26-character lowercase time-ordered ULID-style opaque identifier.
func NewOpaqueID() (string, error) {
	var raw [16]byte
	ms := uint64(time.Now().UTC().UnixMilli())
	var tsBuf [8]byte
	binary.BigEndian.PutUint64(tsBuf[:], ms)
	copy(raw[0:6], tsBuf[2:8])
	if _, err := rand.Read(raw[6:16]); err != nil {
		return "", fmt.Errorf("generate random id bytes: %w", err)
	}

	var out [26]byte
	// Encode 48-bit timestamp into 10 Crockford base32 characters.
	out[0] = crockfordLower[(raw[0]&0xe0)>>5]
	out[1] = crockfordLower[raw[0]&0x1f]
	out[2] = crockfordLower[(raw[1]&0xf8)>>3]
	out[3] = crockfordLower[((raw[1]&0x07)<<2)|((raw[2]&0xc0)>>6)]
	out[4] = crockfordLower[(raw[2]&0x3e)>>1]
	out[5] = crockfordLower[((raw[2]&0x01)<<4)|((raw[3]&0xf0)>>4)]
	out[6] = crockfordLower[((raw[3]&0x0f)<<1)|((raw[4]&0x80)>>7)]
	out[7] = crockfordLower[(raw[4]&0x7c)>>2]
	out[8] = crockfordLower[((raw[4]&0x03)<<3)|((raw[5]&0xe0)>>5)]
	out[9] = crockfordLower[raw[5]&0x1f]

	// Encode 80-bit randomness into 16 Crockford base32 characters.
	out[10] = crockfordLower[(raw[6]&0xf8)>>3]
	out[11] = crockfordLower[((raw[6]&0x07)<<2)|((raw[7]&0xc0)>>6)]
	out[12] = crockfordLower[(raw[7]&0x3e)>>1]
	out[13] = crockfordLower[((raw[7]&0x01)<<4)|((raw[8]&0xf0)>>4)]
	out[14] = crockfordLower[((raw[8]&0x0f)<<1)|((raw[9]&0x80)>>7)]
	out[15] = crockfordLower[(raw[9]&0x7c)>>2]
	out[16] = crockfordLower[((raw[9]&0x03)<<3)|((raw[10]&0xe0)>>5)]
	out[17] = crockfordLower[raw[10]&0x1f]
	out[18] = crockfordLower[(raw[11]&0xf8)>>3]
	out[19] = crockfordLower[((raw[11]&0x07)<<2)|((raw[12]&0xc0)>>6)]
	out[20] = crockfordLower[(raw[12]&0x3e)>>1]
	out[21] = crockfordLower[((raw[12]&0x01)<<4)|((raw[13]&0xf0)>>4)]
	out[22] = crockfordLower[((raw[13]&0x0f)<<1)|((raw[14]&0x80)>>7)]
	out[23] = crockfordLower[(raw[14]&0x7c)>>2]
	out[24] = crockfordLower[((raw[14]&0x03)<<3)|((raw[15]&0xe0)>>5)]
	out[25] = crockfordLower[raw[15]&0x1f]

	return string(out[:]), nil
}

// IsValidOpaqueID checks that id consists solely of 16..64 lowercase ASCII letters/digits.
func IsValidOpaqueID(id string) bool {
	if len(id) < 16 || len(id) > 64 {
		return false
	}
	for i := 0; i < len(id); i++ {
		c := id[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'z')) {
			return false
		}
	}
	return true
}

// SanitizeExtension returns a safe allowlisted lowercase video extension or ".bin".
func SanitizeExtension(filename string) string {
	normalized := strings.ReplaceAll(filename, "\\", "/")
	base := filepath.Base(normalized)
	ext := strings.ToLower(filepath.Ext(base))
	if _, ok := allowedVideoExtensions[ext]; ok {
		return ext
	}
	return ".bin"
}

var allowedImageExtensions = map[string]struct{}{
	".jpg":  {},
	".jpeg": {},
	".png":  {},
	".webp": {},
	".gif":  {},
	".avif": {},
}

// SanitizeImageExtension returns a safe allowlisted lowercase image extension.
func SanitizeImageExtension(filename string) (string, bool) {
	normalized := strings.ReplaceAll(filename, "\\", "/")
	base := filepath.Base(normalized)
	ext := strings.ToLower(filepath.Ext(base))
	_, ok := allowedImageExtensions[ext]
	return ext, ok
}

// SanitizeComicFolderSlug produces a safe ASCII folder slug for readable comic storage directories.
func SanitizeComicFolderSlug(name string) string {
	var b strings.Builder
	prevUnderscore := false
	for i := 0; i < len(name); i++ {
		c := name[i]
		isAlphaNum := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
		if isAlphaNum || c == '-' {
			b.WriteByte(c)
			prevUnderscore = false
		} else if !prevUnderscore && b.Len() > 0 {
			b.WriteByte('_')
			prevUnderscore = true
		}
		if b.Len() >= 64 {
			break
		}
	}
	slug := strings.Trim(b.String(), "_-")
	if slug == "" {
		return "comic"
	}
	return slug
}

// IsAllowedVideoFilename reports whether filename has an allowlisted video extension.
func IsAllowedVideoFilename(filename string) bool {
	normalized := strings.ReplaceAll(filename, "\\", "/")
	base := filepath.Base(normalized)
	ext := strings.ToLower(filepath.Ext(base))
	_, ok := allowedVideoExtensions[ext]
	return ok
}
