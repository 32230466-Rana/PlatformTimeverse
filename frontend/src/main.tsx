import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { SessionProvider } from './session';
import { ToastProvider } from './hooks';
import { adoptPathRoute } from './router';
import './style.css';

adoptPathRoute();
createRoot(document.getElementById('root')!).render(<React.StrictMode><SessionProvider><ToastProvider><App /></ToastProvider></SessionProvider></React.StrictMode>);
