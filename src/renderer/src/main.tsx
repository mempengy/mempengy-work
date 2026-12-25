import { render } from 'preact';
import './index.css';
import { App } from './App';
import { startFeatures } from './contrib-host/registry';
import { rendererFeatures } from '../../../contrib/renderer';

startFeatures(rendererFeatures);
render(<App />, document.getElementById('app')!);
