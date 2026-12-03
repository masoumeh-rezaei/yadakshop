import { Building2, CheckCheck, ClipboardList, Clock3, LoaderCircle, MapPin, RefreshCw, Search, Truck, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { DriverTask } from '../types';
import { assignmentKey } from '../hooks/useTasks';
import { formatTaskTimestamp, taskElapsed } from '../utils/taskTime';

interface Props {
  tasks: DriverTask[];
  loading: boolean;
  error: string;
  pending: ReadonlySet<string>;
  onRefresh: () => void;
  onCancel: (task: DriverTask) => void;
  onShowPlace: (task: DriverTask) => void;
  focusedTaskId?: number | null;
  focusRequest?: number;
}

export function TasksPage(props: Props) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'pending' | 'completed'>(props.focusedTaskId ? 'completed' : 'pending');
  const [now, setNow] = useState(Date.now());
  const scrolled = useRef('');
  const focusedStatus = props.tasks.find(task => task.id === props.focusedTaskId)?.status;
  useEffect(() => {
    const update = () => { if (!document.hidden) setNow(Date.now()); };
    const timer = window.setInterval(update, 30_000);
    document.addEventListener('visibilitychange', update);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', update); };
  }, []);
  useEffect(() => { if (props.focusedTaskId) { setFilter(focusedStatus === 'pending' ? 'all' : 'completed'); setSearch(''); } }, [props.focusedTaskId, props.focusRequest, focusedStatus]);
  useEffect(() => {
    if (!props.focusedTaskId) return;
    const key = `${props.focusedTaskId}:${props.focusRequest}`;
    if (scrolled.current === key) return;
    const frame = requestAnimationFrame(() => {
      const card = document.getElementById(`task-${props.focusedTaskId}`);
      if (card) { scrolled.current = key; card.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
    });
    return () => cancelAnimationFrame(frame);
  }, [props.focusedTaskId, props.focusRequest, props.tasks, filter]);
  const remaining = props.tasks.filter((task) => task.status === 'pending').length;
  const visible = useMemo(() => props.tasks.filter((task) => (filter === 'all' || task.status === filter) &&
    `${task.driverName || ''} ${task.driverPhone} ${task.placeName} ${task.description || ''}`.toLocaleLowerCase('fa-IR').includes(search.trim().toLocaleLowerCase('fa-IR'))), [props.tasks, filter, search]);
  return <section className="tasks-page" aria-label="مدیریت وظایف">
    <div className="tasks-summary"><span className="tasks-summary-icon"><ClipboardList size={25} /></span><div><h2>وظایف پیک‌ها</h2><p>تخصیص‌ها را از روی پین پیک یا مکان روی نقشه مدیریت کنید.</p></div><b>{remaining.toLocaleString('fa-IR')} <small>در انتظار انجام</small></b></div>
    <div className="tasks-toolbar"><div className="task-filters" role="group" aria-label="وضعیت وظایف">{(['pending', 'completed', 'all'] as const).map((value) => <button type="button" key={value} className={filter === value ? 'active' : ''} aria-pressed={filter === value} onClick={() => setFilter(value)}>{value === 'pending' ? 'در انتظار' : value === 'completed' ? 'انجام‌شده' : 'همه'}</button>)}</div>
      <label className="tasks-search"><Search size={17} /><input aria-label="جست‌وجوی وظایف" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="جست‌وجوی پیک یا مکان" /></label>
      <button type="button" className="tasks-refresh" onClick={props.onRefresh} aria-label="به‌روزرسانی وظایف"><RefreshCw size={17} /></button></div>
    {props.error && <div className="task-page-error" role="alert">{props.error}<button type="button" onClick={props.onRefresh}>تلاش مجدد</button></div>}
    {props.loading ? <div className="tasks-empty" role="status"><LoaderCircle className="animate-spin" /> در حال دریافت وظایف…</div>
      : props.error ? null : !visible.length ? <div className="tasks-empty"><ClipboardList size={35} /><b>وظیفه‌ای برای نمایش نیست</b><p>روی پین یک مکان یا پیک کلیک کنید و انتخاب‌های موردنظر را ثبت کنید.</p></div>
      : <div className="tasks-grid">{visible.map((task) => {
        const done = task.status === 'completed';
        const busy = props.pending.has(assignmentKey(task.driverId, task.placeId));
        return <article key={task.id} id={`task-${task.id}`} className={`task-card ${done ? 'completed' : ''} ${props.focusedTaskId === task.id ? 'task-highlighted' : ''}`}>
          <div className="task-card-top"><span className="task-place-icon"><Building2 size={22} /></span><div><h3>{task.placeName}</h3><span className={`task-status ${done ? 'done' : ''}`}>{done ? <CheckCheck size={13} /> : <Clock3 size={13} />}{done ? 'انجام‌شده' : 'در انتظار انجام'}</span></div></div>
          <div className="task-driver"><Truck size={16} /><b>{task.driverName || 'پیک بدون نام'}</b><span dir="ltr">{task.driverPhone}</span></div>
          {task.description && <p className="task-description">{task.description}</p>}
          <div className="task-assigned-at"><time dateTime={task.assignedAt}>تخصیص: {formatTaskTimestamp(task.assignedAt)}</time>
            {done && <time dateTime={task.completedAt || task.updatedAt}>انجام: {formatTaskTimestamp(task.completedAt || task.updatedAt)}</time>}
            <span className="task-elapsed">{taskElapsed(done ? task.completedAt || task.updatedAt : task.assignedAt, now)} از {done ? 'انجام وظیفه' : 'تخصیص وظیفه'} گذشته است.</span>
          </div>
          <div className="task-actions"><button type="button" onClick={() => props.onShowPlace(task)}><MapPin size={14} /> نمایش مکان</button>{!done && <button type="button" className="task-cancel" disabled={busy} aria-label={`لغو وظیفه ${task.placeName} برای ${task.driverName || task.driverPhone}`} onClick={() => props.onCancel(task)}>{busy ? <LoaderCircle size={14} className="animate-spin" /> : <X size={14} />}</button>}</div>
        </article>;
      })}</div>}
  </section>;
}
