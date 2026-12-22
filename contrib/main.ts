/** Every feature's main-process half. The core imports only this file: add a feature's line here. */
import type { MainFeature } from '../src/main/contrib-host/types';
import { meetingMain } from './meeting/main';
import { scratchpadMain } from './scratchpad/main';

export const mainFeatures: MainFeature[] = [scratchpadMain, meetingMain];
