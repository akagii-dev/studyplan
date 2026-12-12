import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './app/App';
// Dusk Fresh UI faces (Wix Madefor Display + Text) and Game UI faces (Montserrat + Zen Kaku),
// all bundled locally so the desktop app runs offline under strict CSP.
import '@fontsource/wix-madefor-display/500.css';
import '@fontsource/wix-madefor-display/600.css';
import '@fontsource/wix-madefor-text/400.css';
import '@fontsource/wix-madefor-text/500.css';
import '@fontsource/wix-madefor-text/600.css';
import '@fontsource/montserrat/900-italic.css';
import '@fontsource/zen-kaku-gothic-new/900.css';
import './index.css';
import { startLanRuntime } from './runtime';
import { installThemeTransitionGuard } from './app/themeTransitionGuard';
startLanRuntime();
installThemeTransitionGuard();
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
