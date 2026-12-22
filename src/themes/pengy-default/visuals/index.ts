import type { Visuals } from '../../visuals';
import { Avatar } from './Avatar';
import { Mark } from './Mark';
import { OnboardingArt } from './OnboardingArt';
import { Peek } from './Peek';
import { Queue } from './Queue';
import { Waiting } from './Waiting';

export const visuals: Visuals = { Mark, Peek, Waiting, Queue, OnboardingArt, Avatar };
