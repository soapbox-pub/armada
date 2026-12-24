import { Component, type ErrorInfo, type ReactNode } from "react";

import { FormattedMessage } from "@/i18n";
import { isChunkLoadError } from "@/lib/chunkReload";

interface Props {
  /** What is drawn: once it is another, it is tried again. */
  content: string;
  children: ReactNode;
}

interface State {
  error: Error | null;
  content: string;
}

/**
 * Around one message's body, which is anyone's input: should drawing it throw, that
 * message says so, and the app's crash screen isn't shown to everyone who opens the channel.
 */
export class ContentBoundary extends Component<Props, State> {
  state: State = { error: null, content: this.props.content };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return props.content === state.content ? null : { error: null, content: props.content };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("A message's body failed to render:", error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    // A chunk replaced by a deploy is for the app's own boundary, which reloads.
    if (isChunkLoadError(error)) throw error;
    return (
      <p className="text-sm italic text-muted-foreground">
        <FormattedMessage id="chatContent.failed" defaultMessage="This message couldn't be shown." />
      </p>
    );
  }
}
