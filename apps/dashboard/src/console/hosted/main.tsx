import { createRoot } from 'react-dom/client';
import { HostedApp } from './HostedApp';
import '../../theme.css';
import '../../styles.css';
import '../console.css';
import './hosted.css';

const root = document.getElementById('root');
if (root) createRoot(root).render(<HostedApp storage={window.localStorage} />);
