import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import '@fontsource-variable/inter/opsz.css';
import './styles/base.css';
import './styles/controls.css';
import './styles/shell.css';
import './styles/mail.css';
import './styles/compose.css';
import './styles/queue.css';
import './styles/settings.css';
import './styles/overlays.css';
import './styles/signin.css';

const root = document.getElementById('root');

if (!root) {
  throw new Error('Application root is missing');
}

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
