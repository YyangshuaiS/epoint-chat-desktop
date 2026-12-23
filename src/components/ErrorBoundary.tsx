import { Component, type ErrorInfo, type ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
  title?: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

/**
 * 全局渲染异常兜底边界，避免单点渲染错误导致整个窗口白屏且无法恢复。
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const message = error instanceof Error ? error.message : String(error || '未知渲染错误');
    return { hasError: true, message };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error('[ErrorBoundary] 捕获到渲染异常：', error, info?.componentStack);
  }

  private handleReload = () => {
    window.location.reload();
  };

  private handleRetry = () => {
    this.setState({ hasError: false, message: '' });
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }
    return (
      <div
        className="h-screen w-screen flex items-center justify-center p-6"
        style={{ backgroundColor: 'var(--bg-canvas, #0f1115)', color: 'var(--text-primary, #e5e7eb)' }}
      >
        <div
          className="max-w-md w-full rounded-xl border p-5 space-y-3 shadow-lg"
          style={{
            backgroundColor: 'var(--bg-surface, #161922)',
            borderColor: 'var(--border-subtle, #2a2f3d)'
          }}
        >
          <div className="text-[15px] font-semibold">
            {this.props.title || '界面遇到意外错误'}
          </div>
          <div
            className="text-[12px] break-words rounded-md p-2.5 font-mono"
            style={{
              backgroundColor: 'var(--bg-elevated, #1d2130)',
              color: 'var(--text-secondary, #9ca3af)'
            }}
          >
            {this.state.message || '未知错误'}
          </div>
          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={this.handleRetry}
              className="px-3 h-8 rounded-md text-[12px] border cursor-pointer"
              style={{
                borderColor: 'var(--border-subtle, #2a2f3d)',
                color: 'var(--text-primary, #e5e7eb)'
              }}
            >
              尝试恢复
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              className="px-3 h-8 rounded-md text-[12px] font-medium text-white cursor-pointer"
              style={{ backgroundColor: 'var(--brand, #3b82f6)' }}
            >
              重新加载界面
            </button>
          </div>
        </div>
      </div>
    );
  }
}
