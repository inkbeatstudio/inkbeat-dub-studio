import { render } from 'preact';
import { App } from './ui/App';
import { boot } from './app/store';

render(<App />, document.getElementById('app')!);
boot();
