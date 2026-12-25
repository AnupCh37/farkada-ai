import unittest

from pydantic import ValidationError

from main import ShipperMatchRequest, TransportRequestCreate


class ShipperSchemaTests(unittest.TestCase):
    def test_transport_request_accepts_requested_categories(self):
        categories = [
            "Chemical goods",
            "Heavy metals",
            "Farming goods",
            "Industrial items",
            "Food and beverages",
            "Construction materials",
            "Textiles and garments",
            "Electronics and appliances",
            "Furniture and household goods",
            "Automotive parts",
        ]

        for category in categories:
            with self.subTest(category=category):
                request = TransportRequestCreate(
                    shipper_name="Test Shipper",
                    start="Malekhu",
                    end="Kalimati",
                    weight=250,
                    category=category,
                    item_description="A shipment item",
                    departure_date="2026-12-25",
                )
                self.assertEqual(request.category, category)

                match_request = ShipperMatchRequest(
                    weight=250,
                    category=category,
                    item_description="A shipment item",
                    start="Malekhu",
                    end="Kalimati",
                )
                self.assertEqual(match_request.category, category)

    def test_rejects_unapproved_category_and_missing_item_description(self):
        with self.assertRaises(ValidationError):
            TransportRequestCreate(
                start="Malekhu",
                end="Kalimati",
                weight=250,
                category="Other",
                item_description="Item",
                departure_date="2026-12-25",
            )

        with self.assertRaises(ValidationError):
            ShipperMatchRequest(
                weight=250,
                category="Farming goods",
                start="Malekhu",
                end="Kalimati",
            )

if __name__ == "__main__":
    unittest.main()
