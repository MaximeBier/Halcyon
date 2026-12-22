import { mount } from 'svelte';
import App from './App.svelte';
import { applyTokens } from '../styles/ui-tokens';
import { keepCopy } from '../worker/register';
import '../styles/fonts-broadcast.css';
import '../styles/fonts-ui.css';
import '../styles/app.css';
import '../styles/controls.css';

// Only the capture page. The overlay consumes no interface token, and handing
// it some would reopen the coupling this separation closes.
applyTokens(document.documentElement);

mount(App, { target: document.getElementById('app')! });

// After the page is up, which owes nothing to its copy. Not from the dev
// server: it builds no worker, and a copy would outlive the code being edited.
if (import.meta.env.PROD) void keepCopy('/capture.html');
