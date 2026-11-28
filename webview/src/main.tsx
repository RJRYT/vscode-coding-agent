import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { VSCodeProvider } from './context/VSCodeContext';
import { AgentProvider } from './context/AgentContext';
import { ErrorBoundary } from './components/shared/ErrorBoundary';
import './tailwind.css';
import './app.css';

const root = document.getElementById('root');
if (!root) throw new Error('React root element was not found.');

createRoot(root).render(
  <React.StrictMode>
    <VSCodeProvider>
      <ErrorBoundary>
        <AgentProvider>
          <App />
        </AgentProvider>
      </ErrorBoundary>
    </VSCodeProvider>
  </React.StrictMode>
);
