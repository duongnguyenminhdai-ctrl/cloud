import React, { lazy } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { attemptChunkReloadOnce, isChunkLoadError } from '../utils/chunkLoadRecovery';

export function lazyWithRetry(importer) {
  return lazy(async () => {
    try {
      return await importer();
    } catch (err) {
      if (isChunkLoadError(err) && attemptChunkReloadOnce()) {
        // Giữ Suspense ở trạng thái loading trong lúc trình duyệt tải lại trang mới
        return new Promise(() => {});
      }
      throw err;
    }
  });
}

export class RouteErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error) {
    if (isChunkLoadError(error)) {
      attemptChunkReloadOnce();
    }
  }

  componentDidUpdate(prevProps) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, error: null });
    }
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const chunkErr = isChunkLoadError(this.state.error);
    return (
      <div className="flex-1 flex items-center justify-center px-4 py-16">
        <div className="max-w-md w-full rounded-2xl border border-[rgba(43,39,33,0.12)] dark:border-[rgba(240,234,224,0.14)] bg-[#f7f4ee] dark:bg-[#1e1b18] p-6 text-center shadow-md space-y-4">
          <AlertCircle className="w-11 h-11 text-[#EE4D2D] mx-auto" />
          <h2 className="text-lg font-bold text-[#2b2721] dark:text-[#ede6d8]">
            {chunkErr ? 'FoodFast vừa cập nhật phiên bản mới' : 'Không thể hiển thị trang này'}
          </h2>
          <p className="text-sm text-[#2b2721]/70 dark:text-[#ede6d8]/70">
            {chunkErr
              ? 'Vui lòng tải lại trang để đồng bộ gói giao diện mới nhất.'
              : 'Đã xảy ra sự cố tạm thời khi tải nội dung. Bạn có thể tải lại trang để tiếp tục.'}
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-[#EE4D2D] hover:bg-[#d84325] text-white text-sm font-semibold transition-colors cursor-pointer"
          >
            <RefreshCw className="w-4 h-4" />
            Tải lại trang
          </button>
        </div>
      </div>
    );
  }
}
