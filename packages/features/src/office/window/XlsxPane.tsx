import { useMemo, useRef } from 'preact/hooks';
import { useSyncExternalStore } from 'preact/compat';
import { defineXlsxPlugin, XlsxEditor, type XlsxPluginGeometry } from '@betteroffice/xlsx-react';
import type { OfficeLiveChange } from '@mempengy/shared/features/office/common/live';
import { XlsxSheetControls, XlsxSnackbar } from './xlsx-sheets';
import { XlsxFormulaBar, XlsxToolbar } from './XlsxToolbar';
import { AGENT, fading, type PaneProps } from './types';

// The editor sizes its scroll spacer to the currently used cells. Keep Excel's
// full default sheet reachable even when the workbook starts mostly empty.
const GRID_SCROLL_CSS = `
[role='application'][aria-label='Spreadsheet editor'] [data-testid='xlsx-scroll'] > :first-child {
  min-width: 1048576px !important;
  min-height: 25165824px !important;
}`;

const makeBar = (comment: PaneProps['comment'], artifactId?: number) => (
  <>
    <XlsxFormulaBar />
    <XlsxToolbar comment={comment} artifactId={artifactId} />
    <XlsxSheetControls />
    <XlsxSnackbar />
  </>
);

type Api = Parameters<NonNullable<React.ComponentProps<typeof XlsxEditor>['onReady']>>[0];

type Spot = Parameters<XlsxPluginGeometry['getRangeRect']>[0];

function cellKind(value: unknown): 'number' | 'bool' | 'text' {
  if (typeof value === 'number') {
    return 'number';
  }

  return typeof value === 'boolean' ? 'bool' : 'text';
}

/** The smallest range around the cells written. */
function around(sheetId: string, cells: { cell: string }[]): Spot | null {
  const at = cells.flatMap(({ cell }) => {
    const match = /^\$?([A-Z]+)\$?(\d+)$/i.exec(cell);
    if (!match) {
      return [];
    }

    const col = [...match[1]!.toUpperCase()].reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0) - 1;

    return [{ row: Number(match[2]) - 1, col }];
  });
  if (!at.length) {
    return null;
  }

  const rows = at.map((cell) => cell.row);
  const cols = at.map((cell) => cell.col);

  return { sheetId, range: { top: Math.min(...rows), left: Math.min(...cols), bottom: Math.max(...rows), right: Math.max(...cols) } };
}

/** An outline with the agent's name over the cells it just wrote, the way another person's selection would show. */
function agentMark() {
  const mark = fading<Spot>();
  const Overlay = ({ geometry }: { geometry: XlsxPluginGeometry }) => {
    const spot = useSyncExternalStore(mark.subscribe, mark.get);
    const rect = spot && geometry.getRangeRect(spot);
    if (!rect) {
      return null;
    }

    return (
      <div
        data-testid="agent-mark"
        style={{
          position: 'absolute',
          left: rect.x,
          top: rect.y,
          width: rect.width,
          height: rect.height,
          border: `2px solid ${AGENT.color}`,
          boxSizing: 'border-box',
          pointerEvents: 'none'
        }}
      >
        {/* Below the cell on the first row, where there is no room above. */}
        <span
          style={{
            position: 'absolute',
            left: -2,
            ...(rect.y < 18 ? { top: '100%' } : { bottom: '100%' }),
            background: AGENT.color,
            color: 'var(--on-color)',
            font: '11px/16px system-ui',
            padding: '0 5px',
            whiteSpace: 'nowrap'
          }}
        >
          {AGENT.name}
        </span>
      </div>
    );
  };

  return { show: mark.show, plugin: defineXlsxPlugin({ id: 'mempengy.presence', createState: () => null, overlay: Overlay }) };
}

/** Writes the agent's cells through the editor, so everything else in the open workbook stays as the user has it. */
async function write(api: Api, change: Extract<OfficeLiveChange, { format: 'xlsx' }>, show: (spot: Spot) => void): Promise<boolean> {
  const e = api as unknown as {
    readCells: (request: { ranges: [] }) => Promise<{ ok: boolean; version: string; sheets: { sheetId: string; name: string }[] }>;
    applyEdits: (request: unknown) => Promise<{ ok: boolean }>;
  };
  const read = await e.readCells({ ranges: [] });
  // The agent names a sheet as the engine does: by its name or by its id (`sheet:0`).
  const sheetId = read.ok ? read.sheets.find((sheet) => sheet.name === change.sheet || sheet.sheetId === change.sheet)?.sheetId : undefined;
  if (!sheetId) {
    return false;
  }

  const steps = change.cells.map(({ cell, value = null, formula }) => {
    // The default editor takes only this form of range, though the types also allow a plain string.
    const target = { sheetId, range: { kind: 'a1', a1: cell } };
    if (formula) {
      return { op: 'setFormulas', target, formulas: [[formula.replace(/^=/, '')]] };
    }

    const typed = value === null ? { kind: 'empty' } : { kind: cellKind(value), value };

    return { op: 'setCellValues', target, values: [[typed]] };
  });
  // `history: 'none'` keeps the write out of the user's Undo, as with another person's edit.
  const { ok } = await e.applyEdits({ expectVersion: read.version, source: 'agent', history: 'none', steps });
  const spot = around(sheetId, change.cells);
  if (ok && spot) {
    show(spot);
  }

  return ok;
}

/** Excel. Like PowerPoint it has no theme, so the grid stays light; the toolbar around it is the app's own. */
export default function XlsxPane({ file, onSave, onState, onUserEdit, onReady, onLive, comment, artifactId }: PaneProps) {
  const editor = useRef<Api | null>(null);
  const mark = useMemo(agentMark, []);
  // The editor reports the agent's write as a change too.
  const writing = useRef(false);
  const plugins = useMemo(() => [mark.plugin], [mark]);

  return (
    <>
      <style>{GRID_SCROLL_CSS}</style>
      <XlsxEditor
        file={file}
        toolbar={makeBar(comment, artifactId)}
        showSheetHeaders
        plugins={plugins}
        autosave={{ idleMs: 1500 }}
        onSave={onSave}
        onChange={() => !writing.current && onUserEdit()}
        onSaveState={(saveState, saveInfo) => onState(saveState, saveInfo.error)}
        onReady={(api) => {
          editor.current = api;
          onReady(async () => onSave(await api.save()));
          onLive({
            begin: async () => ({}),
            apply: async (change) => {
              if (change.format !== 'xlsx' || !editor.current) {
                return false;
              }

              writing.current = true;
              try {
                return await write(editor.current, change, mark.show);
              } finally {
                writing.current = false;
              }
            }
          });
        }}
        style={{ height: '100%', minHeight: 0, minWidth: 0 }}
      />
    </>
  );
}
