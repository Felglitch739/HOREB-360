import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { ArrowUpRight, Award, Sparkles, Ticket } from 'lucide-react';
import { getEligibleRaffleTickets } from '../domain/rules';
import type { DemoState, RaffleDraw, RaffleTicket } from '../domain/types';
import './raffles.css';

export function raffleYear() {
  return Number(new Intl.DateTimeFormat('en', {
    timeZone: 'America/Matamoros', year: 'numeric',
  }).format());
}

export function RafflesView({ state, practice }: { state: DemoState; practice?: boolean }) {
  const [year, setYear] = useState(raffleYear);
  const eligible = getEligibleRaffleTickets(state, year);
  const draws = (state.raffleDraws ?? []).filter((draw) => draw.year === year);
  const link = new URLSearchParams({ sorteo: String(year) });
  if (practice) link.set('practica', '1');

  return (
    <section className="card" data-tour="admin-panel">
      <div className="raffle-toolbar">
        <label className="field">
          Año de los boletos
          <input className="input" type="number" min={2025} max={2100} value={year || ''}
            onChange={(event) => setYear(Number(event.target.value))} />
        </label>
        <p><strong>{eligible.length}</strong> boletos elegibles</p>
        {(year >= 2025 && year <= 2100) && (
          <a className="btn btn-primary" href={`?${link}`} target="_blank" rel="noopener noreferrer">
            <ArrowUpRight size={16} aria-hidden="true" />
            {practice ? 'Abrir sorteo de práctica' : 'Abrir sorteo en vivo'}
          </a>
        )}
        {import.meta.env.DEV && !practice && (
          <a className="btn btn-secondary" href={`?sorteo=${raffleYear()}&practica=1`}
            target="_blank" rel="noopener noreferrer">
            Probar con 20 boletos
          </a>
        )}
      </div>
      <p className="muted">Se incluye un boleto por cada combo gratis completado, según el programa de lealtad.</p>
      <h2 className="card-title">Historial de sorteos</h2>
      {draws.length === 0 && <p className="muted">Aún no hay sorteos para este año.</p>}
      {draws.map((draw) => (
        <article className="raffle-winner-card" key={draw.id}>
          <div>
            <strong>{draw.winnerTicketCode}</strong>
            <p>{draw.winnerCustomerName} · {draw.winnerCustomerPhone}</p>
            {draw.notes && <p>{draw.notes}</p>}
          </div>
          <small className="muted">
            {new Date(draw.drawnAt).toLocaleString('es-MX')} · {draw.eligibleTicketsCount} boletos
            <br />Por {draw.drawnBy}
          </small>
        </article>
      ))}
    </section>
  );
}

interface LiveRaffleProps {
  year: number;
  tickets: RaffleTicket[];
  practice: boolean;
  online: boolean;
  reload: () => Promise<unknown>;
  draw: (ids: string[], request: string) => Promise<
    { result: RaffleDraw } | { error: string; retrySame?: boolean }
  >;
}

const colors = ['#08655e', '#2444a5', '#65419a', '#9d3c52', '#246082', '#496b37'];
const spinDuration = 5400;
const confettiColors = ['#ffe57a', '#4ce0b3', '#6da6ff', '#f58fce', '#f6f4ff'];
const confetti = Array.from({ length: 36 }, (_, index) => ({
  '--piece-color': confettiColors[index % confettiColors.length],
  '--travel-x': `${(index % 2 === 0 ? 1 : -1) * (18 + (index * 13) % 78)}vw`,
  '--lift': `-${20 + (index * 17) % 42}vh`,
  '--twist': `${(index % 2 === 0 ? 1 : -1) * (280 + (index * 137) % 920)}deg`,
  '--delay': `${index % 9 * 23}ms`,
  '--fall-time': `${1700 + (index * 89) % 850}ms`,
}) as CSSProperties);

export function LiveRaffle({ year, tickets, practice, online, reload, draw }: LiveRaffleProps) {
  const [pool, setPool] = useState<RaffleTicket[]>();
  const [running, setRunning] = useState(false);
  const [spinning, setSpinning] = useState(false);
  const [result, setResult] = useState<RaffleDraw>();
  const [error, setError] = useState('');
  const [angle, setAngle] = useState(0);
  const canvas = useRef<HTMLCanvasElement>(null);
  const timer = useRef<number>(undefined);
  const pending = useRef<{ id: string; pool: RaffleTicket[] }>(undefined);
  const shown = pool ?? tickets;
  const codeCounts = new Map<string, number>();
  for (const ticket of shown) codeCounts.set(ticket.ticketCode, (codeCounts.get(ticket.ticketCode) ?? 0) + 1);
  const winner = result && shown.find((ticket) => ticket.id === result.winnerTicketId);

  useEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (!context) return;
    const size = 560;
    const center = size / 2;
    context.clearRect(0, 0, size, size);
    if (!shown.length) return;
    const width = Math.PI * 2 / shown.length;
    for (const [index, ticket] of shown.entries()) {
      const start = -Math.PI / 2 + width * index;
      context.beginPath();
      context.moveTo(center, center);
      context.arc(center, center, center - 3, start, start + width);
      context.closePath();
      context.fillStyle = colors[index % colors.length];
      context.fill();
      if (shown.length <= 28) {
        context.save();
        context.translate(center, center);
        context.rotate(start + width / 2);
        context.fillStyle = '#fff';
        context.font = '600 20px system-ui';
        context.textAlign = 'right';
        context.fillText(ticket.ticketCode, center - 20, 6, center - 82);
        context.restore();
      }
    }
  }, [shown]);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function start() {
    if (running || result || (!tickets.length && !pending.current)) return;
    const request = pending.current ?? { id: crypto.randomUUID(), pool: tickets };
    pending.current = request;
    setPool(request.pool);
    setRunning(true);
    setError('');
    try {
      const response = await draw(request.pool.map((ticket) => ticket.id), request.id);
      if ('error' in response) {
        setError(response.error);
        if (!response.retrySame) {
          pending.current = undefined;
          setPool(undefined);
          await reload();
        }
        setRunning(false);
        return;
      }
      const winnerIndex = request.pool.findIndex((ticket) => ticket.id === response.result.winnerTicketId);
      const reveal = () => {
        setResult(response.result);
        setSpinning(false);
        setRunning(false);
      };
      if (winnerIndex >= 0) {
        setAngle(360 * 8 - (winnerIndex + 0.5) * 360 / request.pool.length);
      }
      if (winnerIndex < 0 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        reveal();
        return;
      }
      setSpinning(true);
      timer.current = window.setTimeout(reveal, spinDuration + 70);
    } catch {
      setError('Se perdió la conexión. Reintenta para consultar el mismo sorteo.');
      setRunning(false);
    }
  }

  return (
    <main className="raffle-live" style={{ '--spin-duration': `${spinDuration}ms` } as CSSProperties}>
      <header>
        <span className="raffle-live-label"><Ticket size={15} aria-hidden="true" /> HOREB 360 · {practice ? 'Modo Práctica' : 'En vivo'}</span>
        <h1>Sorteo</h1>
        <p>{shown.length} {shown.length === 1 ? 'boleto participante' : 'boletos participantes'} · {year}</p>
      </header>

      {shown.length > 0 && (
        <div className={`raffle-wheel${spinning ? ' is-spinning' : ''}${result ? ' has-winner' : ''}`} aria-hidden="true">
          <div className="raffle-rim" />
          <div className="raffle-pointer" />
          <canvas ref={canvas} width={560} height={560} style={{ transform: `rotate(${angle}deg)` }} />
          <span className="raffle-hub"><Ticket size={30} /></span>
        </div>
      )}

      {result ? (
        <>
          <section className="raffle-result" role="status" aria-live="polite">
            <span className="raffle-medal"><Award size={25} aria-hidden="true" /></span>
            <p>Boleto ganador</p>
            <strong>{result.winnerCustomerName}</strong>
            <span className="raffle-winning-code">{result.winnerTicketCode}</span>
            {winner && (codeCounts.get(winner.ticketCode) ?? 0) > 1 && <small>Folio {winner.orderFolio}</small>}
          </section>
          <div className="raffle-confetti" aria-hidden="true">
            {confetti.map((style, index) => <i key={index} style={style} />)}
          </div>
        </>
      ) : (
        <>
          {!shown.length && <p className="muted">Aún no hay boletos elegibles para este año.</p>}
          {!online && !practice && <p role="status">Conéctate a internet para realizar el sorteo.</p>}
          {error && <p role="alert">{error}</p>}
          <button type="button" className="btn btn-primary raffle-spin-button" onClick={() => void start()}
            disabled={running || (!shown.length && !pending.current) || (!online && !practice)}>
            <Sparkles size={17} aria-hidden="true" />
            {running ? 'Sorteando…' : error && pending.current ? 'Consultar resultado' : practice ? 'Girar en práctica' : 'Realizar sorteo'}
          </button>
          {spinning && <div className="raffle-spin-progress" aria-hidden="true"><span /></div>}
        </>
      )}

      {shown.length > 0 && (
        <details className="raffle-participants">
          <summary>Ver boletos participantes</summary>
          <ul>{shown.map((ticket) => <li key={ticket.id}>{ticket.ticketCode}{(codeCounts.get(ticket.ticketCode) ?? 0) > 1 ? ` · ${ticket.orderFolio}` : null}</li>)}</ul>
        </details>
      )}
    </main>
  );
}
