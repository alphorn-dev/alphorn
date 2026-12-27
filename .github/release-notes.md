### Webhooks and filters
- **Check your filters:** Titles, messages or priorities from several recognized senders have changed, so check any filters you use for the services named below, except Coolify.
- **Clearer monitoring alerts:** Alertmanager, AWS CloudWatch, Azure Monitor, Sentry, PagerDuty and Opsgenie notifications now tell you more about what is affected or what happened.
- **Accurate payment details:** Stripe now shows the correct partial refund amount, why a payment failed and whether an event comes from test mode.
- **Better build updates:** GitHub, Gitea, Forgejo and Jenkins notifications now give more context, and failed GitHub commit statuses and workflow jobs get priority 4.
- **Coolify is recognized:** With the `Auto-detect` message format, Coolify notifications now name the affected server, application, database or task and include the details.
- **Tidier alerts and orders:** Alertmanager now counts only firing alerts as firing, while Shopify names the shop and drops empty reason lines from cancellations.

_Summary written by AI from the changelog below._

<details>
<summary>Full changelog</summary>

### Added

- **Coolify is recognized**: notifications from Coolify's webhook channel now name the affected server, application, database or task and include the details, for example `coolify-main: High disk usage detected (81%)` instead of only "High disk usage detected". This applies to webhooks with the `Auto-detect` message format.

### Changed

- **Notifications say what is affected**: several recognized senders left out the server, project or reason although they send it. If you filter on the title, message or priority of these senders, check your filters.
  - Alertmanager: the instance, namespace and pod of each alert.
  - AWS CloudWatch: the alarm description, the metric and the affected resource.
  - Azure Monitor: the measured value and the threshold.
  - Sentry: the project, at the start of the title.
  - GitHub: commit statuses and workflow jobs show their name, result and link, and failed ones get priority 4.
  - Gitea and Forgejo: pull request reviews show the pull request and the verdict.
  - Jenkins: the project of multibranch and folder jobs.
  - PagerDuty: notes and status updates show the incident, the text and the link.
  - Opsgenie: the entity, the source and the text of a note.
  - Stripe: the reason of a failed payment, and whether an event comes from test mode.
  - Shopify: the shop.

### Fixed

- **Stripe refunds showed the wrong amount**: a partial refund was reported with the full amount of the charge. It now reads, for example, `Refunded: €5.00 of €100.00`.
- **Alertmanager counted resolved alerts as firing**: a group that is still firing now counts only its firing alerts and marks the others as resolved.
- **Shopify cancellations without a reason** no longer contain an empty `Reason:` line.


</details>
