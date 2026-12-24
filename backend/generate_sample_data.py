import random
import pandas as pd

random.seed(42)

CORRIDORS = {
    "prithvi": ["Narayangadh", "Mugling", "Malekhu", "Dhading", "Kalimati"],
    "bp_highway": ["Sindhuli", "Khurkot", "Nepalthok", "Dhulikhel", "Banepa", "Kalimati"],
    "araniko": ["Panchkhal", "Banepa", "Bhaktapur", "Kalimati"],
    "tribhuvan": ["Hetauda", "Palung", "Daman", "Naubise", "Kalimati"],
}

SHIPMENT_ITEMS = {
    "Chemical goods": ["Fertilizer", "Soil conditioner", "Cleaning agent", "Paint"],
    "Heavy metals": ["Steel", "Iron", "Copper", "Aluminum", "Metal scrap"],
    "Farming goods": ["Seeds", "Animal feed", "Farm tools", "Irrigation supplies"],
    "Industrial items": ["Machinery", "Spare parts", "Industrial materials"],
}

# 1. Generate Drivers across all corridors
drivers = []
for i in range(1, 101):  # 100 sample drivers
    corridor_name = random.choice(list(CORRIDORS.keys()))
    stops = CORRIDORS[corridor_name]
    max_weight = random.choice([3000, 4000, 5000, 6000, 8000])
    current_weight = random.randint(0, int(max_weight * 0.6))

    start_idx = random.randint(0, len(stops) - 2)
    end_idx = random.randint(start_idx + 1, len(stops) - 1)

    drivers.append({
        "driver_id": f"DRV-{i:03d}",
        "corridor": corridor_name,
        "current_weight": current_weight,
        "max_weight": max_weight,
        "start": stops[start_idx],
        "end": stops[end_idx],
    })

# 2. Generate Shipper loads across all corridors
shippers = []
for i in range(1, 201):  # 200 sample shipper loads
    corridor_name = random.choice(list(CORRIDORS.keys()))
    stops = CORRIDORS[corridor_name]
    weight = random.choice([300, 500, 700, 900, 1200, 1500, 2000])
    category = random.choice(list(SHIPMENT_ITEMS))
    item_description = random.choice(SHIPMENT_ITEMS[category])

    start_idx = random.randint(0, len(stops) - 2)
    end_idx = random.randint(start_idx + 1, len(stops) - 1)

    shippers.append({
        "shipper_id": f"SHP-{i:03d}",
        "corridor": corridor_name,
        "weight": weight,
        "category": category,
        "item_description": item_description,
        "start": stops[start_idx],
        "end": stops[end_idx],
    })

pd.DataFrame(drivers).to_csv("app/sample_drivers.csv", index=False)
pd.DataFrame(shippers).to_csv("app/sample_shippers.csv", index=False)
print("Generated 100 drivers and 200 shipper loads across 4 corridors!")