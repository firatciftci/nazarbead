import type { ReactNode } from "react";
import type { CaptureTarget } from "../browser.ts";
import { Component } from "react";

export function createRootOptions({ capture }: CaptureTarget) {
  function report(error: unknown) {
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
  override state: { failure: { error: unknown } | null } = { failure: null };

  static getDerivedStateFromError(error: unknown) {
    return { failure: { error } };
  }

  override componentDidCatch(error: unknown) {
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
