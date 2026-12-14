import json
import os
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest.mock import Mock, patch

from scripts import fetch_boxoffice_data as boxoffice


class ReleaseDateTests(unittest.TestCase):
    def test_metadata_accepts_slash_and_iso_dates_and_rejects_invalid_dates(self):
        with tempfile.TemporaryDirectory() as temp:
            details = Path(temp) / "movies-details.json"
            details.write_text(json.dumps([
                {"id": "rl1", "release_date": " 12/18/2026 "},
                {"id": "rl2", "release_date": "2026-12-18"},
                {"id": "rl3", "release_date": "02/30/2026"},
                {"id": "rl4", "release_date": None},
                {"id": "rl2127396865", "release_date": "09/26/2025"},
            ]), encoding="utf-8")
            self.assertEqual(boxoffice.load_movie_release_dates(str(details)), {
                "rl1": date(2026, 12, 18),
                "rl2": date(2026, 12, 18),
                "rl2127396865": date(2025, 9, 19),
            })

    def test_weekend_spanning_new_year(self):
        self.assertEqual(
            boxoffice.parse_weekend_date_range("Dec 31 - Jan 2", date(2026, 12, 18)),
            (date(2026, 12, 31), date(2027, 1, 2)),
        )

    def test_january_refresh_preserves_december_weekend_year(self):
        release_id = "rl2479981313"
        weekend_url = f"https://www.boxofficemojo.com/release/{release_id}/weekend/"
        response = Mock(status_code=200, url=weekend_url, text="""
            <table>
              <tr><th>Date</th><th>Rank</th><th>Gross</th></tr>
              <tr><td>Dec 18 - 20</td><td>1</td><td>$300</td></tr>
              <tr><td>Jan 1 - 3</td><td>2</td><td>$150</td></tr>
            </table>
        """)
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            picks = root / "movies.json"
            picks.write_text(json.dumps([{
                "pull_through": "2027-01-01",
                "movies": [{"imdb_id": release_id, "title": "Avengers: Doomsday"}],
            }]), encoding="utf-8")
            details = root / "movies-details.json"
            details.write_text(json.dumps([
                {"id": release_id, "release_date": "12/18/2026"},
            ]), encoding="utf-8")
            output = root / "box-office-data.json"
            with (
                patch.dict(os.environ, {"BOX_OFFICE_TODAY": "2027-01-04"}),
                patch.multiple(boxoffice, INPUT_FILE=str(picks), MOVIE_DETAILS_FILE=str(details),
                               OUTPUT_FILE=str(output), SKIP_GIT=True),
                patch.object(boxoffice.requests.Session, "get", return_value=response),
            ):
                boxoffice.main()
            records = json.loads(output.read_text(encoding="utf-8"))
            self.assertEqual([record["Date"] for record in records], [
                "2026-12-18", "2026-12-19", "2026-12-20",
                "2027-01-01", "2027-01-02", "2027-01-03",
            ])
            self.assertEqual(sum(float(record["Daily"].lstrip("$")) for record in records), 450)


if __name__ == "__main__":
    unittest.main()
