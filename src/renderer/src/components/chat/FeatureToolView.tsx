import { Component, type ComponentChildren, type ComponentType } from 'preact';
import { Suspense, lazy } from 'preact/compat';
import { featureToolView } from '@/contrib-host/registry';
import type { ToolViewProps } from '@/contrib-host/types';
import type { Block } from '../../../../shared/transcript';

/** Draws nothing once its content has thrown: the call's own row is still there. */
class Guard extends Component<{ tool: string; children: ComponentChildren }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError = () => ({ failed: true });

  componentDidCatch(error: unknown) {
    console.warn(`[contrib] The view of ${this.props.tool} failed:`, error);
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

const views = new Map<string, ComponentType<ToolViewProps>>();

/** Made lazy once per tool, so a view's state is not reset on every render. */
function viewOf(tool: string): ComponentType<ToolViewProps> | undefined {
  const known = views.get(tool);
  if (known) {
    return known;
  }

  const view = featureToolView(tool);
  if (!view) {
    return undefined;
  }

  const View = lazy(view.load) as unknown as ComponentType<ToolViewProps>;
  views.set(tool, View);

  return View;
}

/** `safe` hands a tool's error to the agent as an ordinary result that starts this way. */
const FAILED = /^Error: /;

/** What a `contrib/` feature draws under its tool's finished call. */
export function FeatureToolView({ b, threadId }: { b: Extract<Block, { kind: 'tool' }>; threadId: string | null }) {
  if (b.state !== 'done' || !b.output || FAILED.test(b.output)) {
    return null;
  }

  const View = viewOf(b.name);
  if (!View) {
    return null;
  }

  return (
    <Guard tool={b.name}>
      <Suspense fallback={null}>
        <div class="mt-1.5">
          <View args={b.args} output={b.output} threadId={threadId} />
        </div>
      </Suspense>
    </Guard>
  );
}
