'use client';

import { useState } from 'react';
import { Check, Copy } from 'lucide-react';

export function CopyCommand({ command }: { command: string }) {
  const [feedback, setFeedback] = useState<'idle' | 'copied' | 'failed'>('idle');

  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      setFeedback('copied');
    } catch {
      setFeedback('failed');
    }
  }

  return <div className="command">
    <button type="button" className="text-button" onClick={copy}>
      {feedback === 'copied' ? <Check size={14} /> : <Copy size={14} />}
      {feedback === 'copied' ? 'Copied' : 'Copy command'}
    </button>
    <p className="sr-only" role="status">
      {feedback === 'copied' && 'Command copied.'}
      {feedback === 'failed' && 'Clipboard unavailable. Select the command and copy it manually.'}
    </p>
    {feedback === 'failed' && <p aria-hidden="true">Select the command and copy it manually.</p>}
    <pre tabIndex={0}><code>{command}</code></pre>
  </div>;
}
