import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import RandomForestClassifier
from sklearn.model_selection import train_test_split

# 1. Generate synthetic (driver, producer) pair features
np.random.seed(42)
n = 2000

weight_fit_ratio = np.random.uniform(0.1, 1.0, n)   # producer_weight / remaining_cap
detour_km = np.random.uniform(0, 40, n)             # extra km required
is_on_corridor = np.random.choice([0, 1], n, p=[0.25, 0.75])
is_perishable = np.random.choice([0, 1], n, p=[0.5, 0.5])

# 2. Define what a "good match" (1) looks like for the MVP
score = (
    (is_on_corridor * 0.5)
    + (weight_fit_ratio * 0.35)
    - (detour_km / 40 * 0.4)
    + (is_perishable * 0.1)
    + np.random.normal(0, 0.05, n)
)
y = (score > 0.45).astype(int)

X = pd.DataFrame({
    "weight_fit_ratio": weight_fit_ratio,
    "detour_km": detour_km,
    "is_on_corridor": is_on_corridor,
    "is_perishable": is_perishable,
})

# 3. Train & save the model
X_train, X_test, y_train, y_test = train_test_split(X, y, test_size=0.2, random_state=42)
model = RandomForestClassifier(n_estimators=100, random_state=42)
model.fit(X_train, y_train)

print(f"Validation Accuracy: {model.score(X_test, y_test):.2f}")
joblib.dump(model, "app/matcher_model.pkl")
print("Saved app/matcher_model.pkl")