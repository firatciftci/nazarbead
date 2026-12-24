import type { ReactNode } from "react";
import { Component } from "react";
import type { CaptureTarget } from "../browser.ts";

export function createRootOptions({ capture }: CaptureTarget): {
  onUncaughtError: (error: unknown) => void;
  onCaughtError: (error: unknown) => void;
  onRecoverableError: (error: unknown) => void;
} {
  function report(error: unknown): void {
    console.error(error);
    capture(error);
  }

  return {
    onUncaughtError: report,
    onCaughtError: report,
    onRecoverableError: report,
  };
}

type ErrorBoundaryProps = {
  tracker: CaptureTarget;
  fallback: ReactNode | ((error: unknown, reset: () => void) => ReactNode);
  children?: ReactNode;
};

export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  { failure: { error: unknown } | null }
> {
  static getDerivedStateFromError(error: unknown): {
    failure: { error: unknown };
  } {
    return { failure: { error } };
  }

  override state: { failure: { error: unknown } | null } = { failure: null };

  override componentDidCatch(error: unknown): void {
    this.props.tracker.capture(error);
  }

  override render(): ReactNode {
    const { failure } = this.state;
    if (failure === null) {
      return this.props.children;
    }

    const { fallback } = this.props;
    return typeof fallback === "function"
      ? fallback(failure.error, () => this.setState({ failure: null }))
      : fallback;
  }
}
