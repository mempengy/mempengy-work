/** What the features' manifests say about the views their tools return, asked by name. */
import { manifests } from '../../contrib/shared';
import type { ContribTool } from './contrib';

const toolOf = (name: string): ContribTool | undefined => manifests.find((manifest) => manifest.tools?.[name])?.tools?.[name];

/** Whether a tool's result may hold a view of a window or a page, and which. */
export const viewOf = (toolName: string): 'window' | 'page' | undefined => toolOf(toolName)?.shows;

/** Whether the tool's result is drawn as a block of the chat by its feature, so its call shows no row. */
export const drawsChatView = (toolName: string): boolean => toolOf(toolName)?.chatView === true;

/** Whether the tool changes an artifact that already exists. */
export const editsArtifact = (toolName: string): boolean => toolOf(toolName)?.editsArtifact === true;

/** Whether only a model that can see images is offered the tool. */
export const needsVision = (toolName: string): boolean => toolOf(toolName)?.needsVision === true;
