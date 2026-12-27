import { AddBlockButton, DragHandleButton, DragHandleMenu, RemoveBlockItem, SideMenu, SideMenuController, type SideMenuProps } from '@blocknote/react';
import { Trash2 } from 'lucide-preact';
import { copy } from '@mempengy/themes/active';

// Only Delete: BlockNote's own menu also offers colours, which a document saved as Markdown would lose.
const BlockMenu = () => (
  <DragHandleMenu>
    <RemoveBlockItem>
      <Trash2 size={13} />
      {copy.common.delete}
    </RemoveBlockItem>
  </DragHandleMenu>
);

function Handles(props: SideMenuProps) {
  return (
    <SideMenu {...props}>
      <AddBlockButton />
      <DragHandleButton dragHandleMenu={BlockMenu} />
    </SideMenu>
  );
}

interface Placing {
  x: number;
  y: number;
  elements: { reference: unknown };
  rects: { reference: { y: number }; floating: { height: number } };
}

/**
 * Centres the handles on the block's first line, measured rather than assumed: BlockNote's own offsets are for its
 * default type sizes.
 */
const onFirstLine = {
  name: 'firstLine',
  fn({ x, y, elements, rects }: Placing) {
    const reference = elements.reference as Element & { contextElement?: Element };
    const block = reference.contextElement ?? reference;
    const line = block.querySelector('.bn-inline-content');
    const gap = 6;
    if (!line) {
      return { x: x - gap, y: y + 4 };
    }

    const inset = line.getBoundingClientRect().top - block.getBoundingClientRect().top;

    return { x: x - gap, y: rects.reference.y + inset + parseFloat(getComputedStyle(line).lineHeight) / 2 - rects.floating.height / 2 };
  }
};

/** The add and drag handles beside the block under the pointer. */
export function DocSideMenu() {
  return <SideMenuController sideMenu={Handles} floatingUIOptions={{ useFloatingOptions: { middleware: [onFirstLine] } }} />;
}
