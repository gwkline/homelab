const schedule = '{namespace="agents",cronjob="email-triage"}';
const active = `kube_cronjob_spec_suspend${schedule} == 0`;
const monitored = 'up{job="email-triage-health"} == 1';
const valid = 'email_triage_health_state{state="valid"} == 1';
const noSuccess = "email_triage_last_success_seconds == 0";
const staleAfter = 2 * 60 * 60;
const overdueSince = (series: string) => `time() - ${series} > ${staleAfter}`;
const alert = (name: string, expr: string, summary: string) => ({
  alert: `EmailTriage${name}`,
  annotations: { summary },
  expr: `count(${expr}) > 0`,
});
const whileActive = (expr: string) => `(${expr}) and on () (${active})`;
const outcome = (name: string, label: string, summary: string) =>
  alert(
    name,
    whileActive(
      `(email_triage_outcome{outcome="${label}"} == 1) and on () (${monitored}) and on () (${valid})`
    ),
    summary
  );

export const emailTriageAlerts = {
  interval: "1m",
  name: "email-triage",
  rules: [
    alert(
      "NeverRun",
      whileActive(
        `(${overdueSince(`kube_cronjob_created${schedule}`)}) and on () (${monitored}) and on () (email_triage_health_state{state="missing"} == 1)`
      ),
      "Email triage has never recorded an attempt"
    ),
    alert(
      "Stale",
      whileActive(
        `((${overdueSince("email_triage_last_attempt_seconds")}) or (${overdueSince("email_triage_last_success_seconds")} and (email_triage_last_success_seconds > 0)) or ((${noSuccess}) and on () (${overdueSince(`kube_cronjob_created${schedule}`)}))) and on () (${monitored}) and on () (${valid})`
      ),
      "Email triage has no recent successful run or attempt"
    ),
    {
      ...alert(
        "MonitorUnavailable",
        `((${active}) and on () ((up{job="email-triage-health"} == 0) or absent(up{job="email-triage-health"}) or absent(email_triage_health_state) or ((email_triage_health_state{state="invalid"} == 1) and on () (${monitored})))) or absent(kube_cronjob_spec_suspend${schedule})`,
        "Email triage schedule or aggregate monitoring is unavailable"
      ),
      for: "5m",
    },
    outcome("Auth", "auth", "Email triage reported an authentication failure"),
    outcome(
      "Scope",
      "scope",
      "Email triage could not verify personal-only scope"
    ),
    outcome("Degraded", "degraded", "Email triage reported degraded operation"),
    {
      ...outcome("Error", "error", "Email triage reported a run error"),
      for: "15m",
    },
  ],
};
