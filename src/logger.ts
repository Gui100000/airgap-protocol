/**
 * AirGap Protocol — Structured In-Memory Logger
 * Session-relative privacy timestamps (T+00:00.0).
 * Never persists to storage; never records secret text payloads.
 */

export type LogLevel = 'INFO' | 'SUCCESS' | 'WARN' | 'ERROR';

export interface LogEntry {
  id: string;
  sessionTime: string;
  level: LogLevel;
  tag: string;
  message: string;
}

type LogListener = (event: LogEntry | { type: 'CLEAR' }) => void;

class AirgapLogger {
  private maxEntries = 500;
  private entries: LogEntry[] = [];
  private listeners = new Set<LogListener>();
  private sessionStartTime = Date.now();

  private formatSessionTime(now: number): string {
    const deltaMs = Math.max(0, now - this.sessionStartTime);
    const totalSecs = Math.floor(deltaMs / 1000);
    const mins = Math.floor(totalSecs / 60);
    const secs = totalSecs % 60;
    const tenths = Math.floor((deltaMs % 1000) / 100);
    return `T+${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${tenths}`;
  }

  private add(level: LogLevel, tag: string, message: string): LogEntry {
    const now = Date.now();
    const entry: LogEntry = {
      id: `${now}-${Math.random().toString(36).slice(2, 7)}`,
      sessionTime: this.formatSessionTime(now),
      level,
      tag,
      message,
    };

    this.entries.push(entry);
    if (this.entries.length > this.maxEntries) {
      this.entries.shift();
    }

    this.listeners.forEach((fn) => {
      try {
        fn(entry);
      } catch {
        // ignore listener errors
      }
    });

    return entry;
  }

  info(tag: string, message: string): LogEntry {
    return this.add('INFO', tag, message);
  }

  success(tag: string, message: string): LogEntry {
    return this.add('SUCCESS', tag, message);
  }

  warn(tag: string, message: string): LogEntry {
    return this.add('WARN', tag, message);
  }

  error(tag: string, message: string): LogEntry {
    return this.add('ERROR', tag, message);
  }

  getEntries(filterLevel: string = 'ALL'): LogEntry[] {
    if (!filterLevel || filterLevel === 'ALL') return [...this.entries];
    const target = filterLevel.toUpperCase();
    return this.entries.filter((e) => e.level === target);
  }

  clear(): void {
    this.entries = [];
    this.sessionStartTime = Date.now();
    this.listeners.forEach((fn) => {
      try {
        fn({ type: 'CLEAR' });
      } catch {
        // ignore listener errors
      }
    });
    this.info('SYSTEM', 'Log buffer cleared and session timer reset to T+00:00.0.');
  }

  subscribe(listener: LogListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  downloadLogFile(): void {
    const text = this.entries
      .map((e) => `[${e.sessionTime}] [${e.level.padEnd(7)}] [${e.tag.padEnd(8)}] ${e.message}`)
      .join('\n');
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'airgap-protocol-session-logs.log';
    document.body.appendChild(a);
    a.click();
    window.setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 200);
  }
}

export const logger = new AirgapLogger();
