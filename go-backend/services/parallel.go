package services

import (
	"context"
	"sync"
)

// RunParallel thực thi các tác vụ độc lập song song với giới hạn số worker,
// tự động hủy các goroutine còn lại khi gặp lỗi đầu tiên (ngữ nghĩa tương đương errgroup)
// và giữ nguyên thứ tự kết quả theo slice đầu vào. Không phụ thuộc thư viện ngoài.
func RunParallel[T any, R any](
	ctx context.Context,
	items []T,
	maxWorkers int,
	fn func(context.Context, T) (R, error),
) ([]R, error) {
	n := len(items)
	if n == 0 {
		return []R{}, nil
	}
	if maxWorkers <= 0 || maxWorkers > n {
		maxWorkers = n
	}

	groupCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	results := make([]R, n)
	sem := make(chan struct{}, maxWorkers)

	var (
		wg       sync.WaitGroup
		errOnce  sync.Once
		firstErr error
	)

	for i, item := range items {
		if groupCtx.Err() != nil {
			break
		}

		acquired := false
		select {
		case sem <- struct{}{}:
			acquired = true
		case <-groupCtx.Done():
		}
		if !acquired {
			break
		}

		if groupCtx.Err() != nil {
			<-sem
			break
		}

		wg.Add(1)
		go func(idx int, value T) {
			defer wg.Done()
			defer func() { <-sem }()

			res, err := fn(groupCtx, value)
			if err != nil {
				errOnce.Do(func() {
					firstErr = err
					cancel()
				})
				return
			}
			results[idx] = res
		}(i, item)
	}

	wg.Wait()
	if firstErr != nil {
		return nil, firstErr
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	return results, nil
}
