import { render } from 'preact';
import './index.css';
import { App } from './App';
import { startFeatures } from './contrib-host/registry';

startFeatures();
render(<App />, document.getElementById('app')!);
