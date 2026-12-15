// The "Uso" tab: how much of each agent's plan is used and when it renews.
// Limits only, never money: what matters is whether there is room to work.
import { useEffect, useState } from "react";
import * as ipc from "../ipc";
import { agentCliFor } from "../projects";
import { planLabel, readAgo, renewsIn, usedNow, windowName, WARN_PERCENT, CRITICAL_PERCENT } from "../planUsage";

/** The windows move over hours; a minute is plenty. */
const POLL_MS = 60_000;

const nameOf = (agent: string) => agentCliFor(agent)?.name ?? agent;

export function UsageView() {
  const [plans, setPlans] = useState<ipc.PlanUsage[] | null>(null);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    let live = true;
    const pull = () => {
      setNow(Date.now());
      ipc.planUsage(null).then((p) => live && setPlans(p), () => live && setPlans((old) => old ?? []));
    };
    pull();
    ipc.profilesList().then(
      (ps) => live && setLabels(Object.fromEntries(ps.map((p) => [p.id, p.label]))),
      () => {},
    );
    const timer = window.setInterval(pull, POLL_MS);
    window.addEventListener("focus", pull);
    return () => {
      live = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", pull);
    };
  }, []);

  if (!plans) return <div className="usage-view" />;
  // An account name only says something when one agent has several.
  const several = (agent: string) => plans.filter((p) => p.agent === agent).length > 1;
  return (
    <div className="usage-view">
      <h2>Uso das IAs</h2>
      {plans.length === 0 && (
        <p className="usage-empty">
          Nenhuma leitura ainda. Os números aparecem depois que o Claude ou o Codex responderem alguma coisa.
        </p>
      )}
      {plans.map((plan) => (
        <section key={`${plan.agent}:${plan.profile}`} className="usage-card">
          <header>
            <strong>{nameOf(plan.agent)}</strong>
            {planLabel(plan) && <span className="usage-plan">{planLabel(plan)}</span>}
            {several(plan.agent) && <span className="usage-plan">{labels[plan.profile] ?? plan.profile}</span>}
            <span className="usage-ago">lido {readAgo(plan.observed, now)}</span>
          </header>
          {plan.windows.map((w) => {
            const used = usedNow(w, now);
            const pct = Math.round(used ?? 0);
            const tone = pct >= CRITICAL_PERCENT ? "critical" : pct >= WARN_PERCENT ? "warn" : "normal";
            return (
              <div key={w.label} className="usage-window">
                <div className="usage-row">
                  <span>Limite de {windowName(w.label)}</span>
                  <span className="usage-pct">{used == null ? "renovou" : `${pct}% usado`}</span>
                </div>
                <div className={`usage-bar is-${tone}`} role="meter" aria-label={`Limite de ${windowName(w.label)}`} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                  <span style={{ width: `${Math.min(100, pct)}%` }} />
                </div>
                <div className="usage-reset">
                  {used == null ? "Sem uso lido desde que renovou." : renewsIn(w, now)}
                </div>
              </div>
            );
          })}
        </section>
      ))}
      <p className="usage-note">
        O Claude atualiza esses números enquanto você usa. O Codex só quando roda, então podem estar atrasados.
      </p>
    </div>
  );
}
