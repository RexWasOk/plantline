# Business needs and UX

These needs are **assumptions** drawn from how order-to-delivery generally works in manufacturing.
No interviews with a real company were held. With real users, the first step would be to test each
row below.

## Users and their questions

| Role          | Question they open the app with               | Where it is answered                    |
| ------------- | --------------------------------------------- | --------------------------------------- |
| Sales         | Can we promise this, and where is that order? | Order form availability, order progress |
| Planner       | What must we make or buy today?               | Dashboard, Planning                     |
| Warehouse     | What can ship, and which lots?                | Allocated orders, reserved lots         |
| Quality       | A batch is bad: who has it?                   | Traceability                            |
| Administrator | Did the ERP get everything?                   | ERP integration, Audit trail            |

## User stories and acceptance criteria

| Story                       | Accepted when                                                     |
| --------------------------- | ----------------------------------------------------------------- |
| Sales confirms an order     | Credit is checked; stock is reserved; any shortfall raises supply |
| Warehouse ships             | Only fully allocated orders ship; expired stock is refused        |
| Planner runs planning       | Preview matches the run; running twice creates nothing new        |
| Quality traces a lot        | Every downstream lot and affected shipment is listed              |
| Sales imports a spreadsheet | All errors are listed by row; nothing is half imported            |

## Design principles

1. **Exceptions first.** The dashboard leads with orders at risk, low stock and expiring lots.
2. **Show the process.** The order pipeline is drawn as a printer's density step wedge, a nod to
   the demo company's trade; each stage is a link.
3. **Only offer what is possible.** Buttons depend on status and role; the server enforces both.
4. **Explain failures.** Messages say what happened and what to do, for example how much of a lot
   is free.
5. **Protect work.** Confirmation before destructive actions, a warning before closing an unsaved order, conflict
   detection instead of silent overwrite.

## Visual system

IBM Plex Sans and Plex Sans Condensed (self-hosted), a cool paper background, navy ink and process
cyan. Colour is never the only signal: statuses carry text.

## Accessibility and devices

Semantic tables with captions, labelled fields, native modal dialogs, a skip link, visible focus,
reduced-motion support, `/` to search. Tables become labelled blocks on phones. Automated axe
checks cover WCAG A and AA in both themes; automated checks do not replace testing with assistive
technology, which has not been done.
