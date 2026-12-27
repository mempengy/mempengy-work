import { Plugin, PluginKey } from 'prosemirror-state';
import { Decoration, DecorationSet, type EditorView } from 'prosemirror-view';
import type { Changed } from './markdown';

// New words fade in like the chat's streamed text. The fade is a ProseMirror decoration, so the editor owns the DOM it lives in.
const fadeKey = new PluginKey<DecorationSet>('fade');
const fadePlugin = new Plugin<DecorationSet>({
  key: fadeKey,
  state: {
    init: () => DecorationSet.empty,
    apply: (tr, set) => (tr.getMeta(fadeKey) as DecorationSet | undefined) ?? set.map(tr.mapping, tr.doc)
  },
  props: { decorations: (state) => fadeKey.getState(state) }
});

/** Fade in the words of `changed` blocks that were not already on screen. */
export function fadeWords(editor: { prosemirrorView?: EditorView }, changed: Changed[]) {
  const view = editor.prosemirrorView;
  if (!view) {
    return;
  }

  if (!view.state.plugins.includes(fadePlugin)) {
    view.updateState(view.state.reconfigure({ plugins: [...view.state.plugins, fadePlugin] }));
  }

  const want = new Map(changed.filter((change) => change.plain).map((change) => [change.id, change.from]));
  const decos: Decoration[] = [];
  view.state.doc.descendants((node, pos) => {
    if (node.type.name !== 'blockContainer') {
      return true;
    }

    const from = want.get(node.attrs.id as string);
    if (from === undefined) {
      return false;
    }

    const content = node.firstChild;
    if (!content || !content.isTextblock) {
      return false;
    }

    const start = pos + 2; // inside the container, inside its text block
    const text: string = content.textContent;
    if (text.length !== content.content.size) {
      return false;
    } // inline nodes in the way: skip rather than mis-place

    for (const match of text.slice(from).matchAll(/\S+/g)) {
      decos.push(Decoration.inline(start + from + match.index!, start + from + match.index! + match[0].length, { class: 'tok-in' }));
    }

    return false;
  });
  view.dispatch(view.state.tr.setMeta(fadeKey, DecorationSet.create(view.state.doc, decos)).setMeta('addToHistory', false));
}
