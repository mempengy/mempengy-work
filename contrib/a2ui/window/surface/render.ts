import type { ComponentChildren } from 'preact';
import { renderColumn, renderRow, renderGrid, renderCard, renderHeading, renderText, renderBadge, renderDivider, renderSpacer, renderTabs } from './layout';
import { renderButton, renderTextField, renderTextArea, renderSelect, renderCheckbox, renderSwitch } from './controls';
import { renderStat, renderProgress, renderAlert, renderList, renderTable, renderAvatar, renderImage } from './data';
import type { NodeContext } from './context';

const NODE_RENDERERS: Record<string, (context: NodeContext) => ComponentChildren> = {
  Column: renderColumn,
  Row: renderRow,
  Grid: renderGrid,
  Card: renderCard,
  Heading: renderHeading,
  Text: renderText,
  Badge: renderBadge,
  Divider: renderDivider,
  Spacer: renderSpacer,
  Button: renderButton,
  TextField: renderTextField,
  TextArea: renderTextArea,
  Select: renderSelect,
  Checkbox: renderCheckbox,
  Switch: renderSwitch,
  Tabs: renderTabs,
  Stat: renderStat,
  Progress: renderProgress,
  Alert: renderAlert,
  List: renderList,
  Table: renderTable,
  Avatar: renderAvatar,
  Image: renderImage
};

/** Draws one node, or nothing for a type the surface does not know. */
export function renderByType(context: NodeContext): ComponentChildren {
  const type = context.component.type;

  return Object.hasOwn(NODE_RENDERERS, type) ? NODE_RENDERERS[type](context) : null;
}
