import { render } from 'preact';
import './index.css';
import { App } from './App';
import { startFeatures } from './contrib-host/registry';
import { registerHuddle } from './huddle/register';

registerHuddle();
startFeatures();
render(<App />, document.getElementById('app')!);
