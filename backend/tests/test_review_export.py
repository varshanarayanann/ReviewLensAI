import csv
from datetime import date
from io import StringIO
from urllib.parse import unquote
from uuid import UUID, uuid4

import pytest
from sqlalchemy import insert

from app.export_names import export_disposition
from app.models.ingestion import IngestionRun, Review
from tests.conftest import USER_A_ID
from tests.test_ingestion_submission import source_targets as source_targets
from tests.test_ingestion_submission import stored_rows
from tests.test_target_workflow import database as database


def test_export_reads_the_complete_current_dataset(client, database, source_targets):
    owner, target = source_targets[0]
    other, foreign = source_targets[1]
    sibling = client.post(
        "/api/targets",
        headers=owner,
        json={
            "name": "Another analysis",
            "source_url": "https://google.com/maps/place/Y",
        },
    ).json()["id"]
    for headers, unrelated in ((owner, sibling), (other, foreign)):
        seeded = client.post(
            f"/api/targets/{unrelated}/ingestions",
            headers=headers,
            json={"csv_text": "rating,review_text\n1,Unrelated review"},
        )
        assert seeded.json()["persisted_count"] == 1

    path = f"/api/targets/{target}/reviews/export.csv"
    empty = client.get(path, headers=owner)
    assert empty.status_code == 200
    assert empty.content == b"id,rating,review_text,review_date\r\n"

    texts = ['Café, "great"!\r\nNext line', "", "=1+1", "  @value", "\ttext"]
    # Exceed both a browser page and the in-memory CSV spool.
    texts += ["Data " * 850] * 256
    run_id = uuid4()
    records = [
        dict(
            id=uuid4(),
            rating=i % 5 + 1,
            review_text=text,
            review_date=date(2026, 11, 5) if i == 0 else None,
            target_id=UUID(target),
            run_id=run_id,
        )
        for i, text in enumerate(texts)
    ]
    with database.begin() as conn:
        conn.execute(
            insert(IngestionRun).values(
                id=run_id,
                target_id=UUID(target),
                state="succeeded",
                persisted_count=len(records),
            )
        )
        conn.execute(insert(Review), records)
    failed = client.post(
        f"/api/targets/{target}/ingestions",
        headers=owner,
        json={"csv_text": "rating,review_text\nunknown,Invalid rating"},
    )
    assert failed.json()["state"] == "failed"

    renamed = client.patch(
        f"/api/targets/{target}", headers=owner, json={"name": "Blue Bottle Mint Plaza"}
    )
    assert renamed.status_code == 200
    response = client.get(path, headers={**owner, "Origin": "http://localhost:5173"})
    assert (
        "content-disposition"
        in response.headers["access-control-expose-headers"].lower()
    )
    assert response.status_code == 200
    assert response.headers["content-type"] == "text/csv; charset=utf-8"
    assert (
        response.headers["content-disposition"]
        == 'attachment; filename="blue-bottle-mint-plaza-reviews.csv"'
    )
    assert "no-store" in response.headers["cache-control"]
    reader = csv.DictReader(StringIO(response.text, newline=""))
    assert reader.fieldnames == ["id", "rating", "review_text", "review_date"]
    expected = {
        str(row["id"]): (
            str(row["rating"]),
            ("'" if i in (2, 3, 4) else "") + row["review_text"],
            str(row["review_date"]) if row["review_date"] else "",
        )
        for i, row in enumerate(records)
    }
    assert [
        (row["id"], (row["rating"], row["review_text"], row["review_date"]))
        for row in reader
    ] == sorted(expected.items())


def test_export_requires_the_verified_owner(client, database, source_targets):
    owner, target = source_targets[0]
    other, _ = source_targets[1]
    client.post(
        f"/api/targets/{target}/ingestions",
        headers=owner,
        json={"csv_text": "rating,review_text\n4,Private text"},
    )
    path = f"/api/targets/{target}/reviews/export.csv"
    before = stored_rows(database)
    assert client.get(path).status_code == 401
    denied = client.get(
        path, headers={**other, "X-Owner-Id": USER_A_ID}, params={"owner_id": USER_A_ID}
    )
    missing = client.get(f"/api/targets/{uuid4()}/reviews/export.csv", headers=other)
    assert denied.status_code == missing.status_code == 404
    assert denied.json() == missing.json()
    assert "Private text" not in denied.text
    assert stored_rows(database) == before


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ('A/B "North" — 𝐏𝐚𝐫𝐤', 'attachment; filename="a-b-north-park-reviews.csv"'),
        (
            "Café 東京",
            'attachment; filename="analysis-{id}-reviews.csv"; '
            "filename*=UTF-8''caf%C3%A9-%E6%9D%B1%E4%BA%AC-reviews.csv",
        ),
        ("…", 'attachment; filename="analysis-{id}-reviews.csv"'),
    ],
)
def test_csv_filename_preserves_names_and_handles_punctuation(name, expected):
    target_id = uuid4()
    assert export_disposition(name, target_id, "reviews.csv") == expected.format(
        id=target_id
    )


def test_multibyte_filename_fits_on_disk():
    disposition = export_disposition("京" * 120, uuid4(), "reviews.csv")
    filename = unquote(disposition.split("UTF-8''")[1])
    assert filename.startswith("京") and filename.endswith("-reviews.csv")
    assert len(filename.encode()) <= 255
