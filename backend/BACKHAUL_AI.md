# Backhaul AI prototype

The AI recommendations are an optional, experimental layer. Existing request
creation, trip matching, route planning, and dispatch actions remain unchanged.
The AI endpoint only returns suggestions; it never accepts a load or dispatches
a driver.

## Generate the demo data and models

From the `backend` directory on Windows:

```powershell
.\venv\Scripts\python.exe -m pip install -r requirements.txt
.\venv\Scripts\python.exe train_backhaul_ai.py
```

The trainer writes `data\synthetic_backhaul_training.csv` and
`app\backhaul_ai_model.pkl`. It creates 6,000 synthetic lane/trip examples from
the project's Nepal road graph and trains separate random-forest regressors
for match fit, travel hours, and weekly lane demand. Use `--rows` to generate a
different dataset size. The reported holdout errors measure agreement with the
synthetic formulas only; they are not real-world model accuracy.
The six additional shipment categories reuse the closest existing synthetic
category code; they are not separately represented in the training data.

The CSV and model are generated artifacts. Rerun the trainer after changing
feature definitions or the road graph; the API reports an error if its model
artifact is unavailable or has an unsupported schema.

## Use the optional recommendation

After posting a pending shipment, choose **Get AI backhaul suggestions** in the
shipper panel. The endpoint evaluates same-date trips that pass the existing
route-planning and payload-capacity checks, then ranks feasible trips and
returns a route, an experimental fit score, estimated travel hours, simulated
weekly lane demand, and an illustrative minimum rate floor.

The route planner remains the current static Nepal graph and distance-based
stop planner. Demand and travel estimates come from synthetic training data;
there is no live traffic or ETA integration. Current cargo category is only a
proxy: the system does not yet model truck equipment, cargo volume, time
windows, hours-of-service, or road restrictions.

## Illustrative pricing assumptions

The rate floor uses these demo defaults in `app\backhaul_ai.py`:

| Assumption | Default |
| --- | ---: |
| Fuel price | NPR 165/liter |
| Fuel efficiency | 4 km/liter |
| Maintenance | NPR 15/km |
| Driver time | NPR 300/hour |
| Handling | NPR 500/load |
| Loading/wait allowance | 1.5 hours |
| Margin | 15% |

These values are placeholders, not current Nepal market rates. The shipment
form does not collect an offered rate, so the system cannot claim a candidate
will be profitable; it only displays an estimated cost and a floor based on
the assumptions above. Update and validate them with fleet data before using
the figure for commercial decisions.
