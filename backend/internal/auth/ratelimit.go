package auth

import (
	"sync"
	"time"
)

const maxLimiterEntries = 1024

type failureBucket struct {
	failures []time.Time
	lastSeen time.Time
}

// RateLimiter tracks failed login attempts in a bounded sliding window.
type RateLimiter struct {
	mu      sync.Mutex
	max     int
	window  time.Duration
	buckets map[string]*failureBucket
	nowFunc func() time.Time
}

// NewRateLimiter creates a bounded sliding-window rate limiter.
func NewRateLimiter(maxAttempts int, window time.Duration) *RateLimiter {
	if maxAttempts < 1 {
		maxAttempts = 1
	}
	if window <= 0 {
		window = 15 * time.Minute
	}
	return &RateLimiter{
		max:     maxAttempts,
		window:  window,
		buckets: make(map[string]*failureBucket),
		nowFunc: time.Now,
	}
}

// Allow reports whether key is currently permitted to attempt login.
func (l *RateLimiter) Allow(key string) (bool, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()

	now := l.nowFunc()
	b, ok := l.buckets[key]
	if !ok {
		return true, 0
	}
	l.pruneLocked(b, now)
	if len(b.failures) == 0 {
		delete(l.buckets, key)
		return true, 0
	}
	b.lastSeen = now
	if len(b.failures) >= l.max {
		retryAfter := b.failures[0].Add(l.window).Sub(now)
		if retryAfter < time.Second {
			retryAfter = time.Second
		}
		return false, retryAfter
	}
	return true, 0
}

// RecordFailure records a failed login attempt for key.
func (l *RateLimiter) RecordFailure(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()

	now := l.nowFunc()
	b, ok := l.buckets[key]
	if !ok {
		if len(l.buckets) >= maxLimiterEntries {
			l.evictOldestLocked(now)
		}
		b = &failureBucket{}
		l.buckets[key] = b
	}
	l.pruneLocked(b, now)
	b.failures = append(b.failures, now)
	b.lastSeen = now
}

// Reset clears recorded failures for key after a successful login.
func (l *RateLimiter) Reset(key string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.buckets, key)
}

func (l *RateLimiter) pruneLocked(b *failureBucket, now time.Time) {
	cutoff := now.Add(-l.window)
	keep := 0
	for _, ts := range b.failures {
		if ts.After(cutoff) {
			b.failures[keep] = ts
			keep++
		}
	}
	b.failures = b.failures[:keep]
}

func (l *RateLimiter) evictOldestLocked(now time.Time) {
	var oldestKey string
	var oldestTime time.Time
	first := true
	for k, b := range l.buckets {
		l.pruneLocked(b, now)
		if len(b.failures) == 0 {
			delete(l.buckets, k)
			return
		}
		if first || b.lastSeen.Before(oldestTime) {
			oldestKey = k
			oldestTime = b.lastSeen
			first = false
		}
	}
	if oldestKey != "" {
		delete(l.buckets, oldestKey)
	}
}
