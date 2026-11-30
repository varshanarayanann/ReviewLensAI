from datetime import UTC, datetime
from urllib.parse import unquote
from uuid import UUID, uuid4

from sqlalchemy import event, insert
from sqlalchemy.exc import OperationalError

from app.models import QuestionExchange
from tests.conftest import USER_A_ID
from tests.test_google_maps_ingestion import request_collection
from tests.test_google_maps_ingestion import source as source
from tests.test_ingestion_submission import source_targets as source_targets
from tests.test_ingestion_submission import stored_rows
from tests.test_review_dataset_integration import create_target, review_rows
from tests.test_target_workflow import database as database


def test_empty_analysis_and_access_denial(client, database, source_targets):
    (owner, target), (other, _) = source_targets
    path = f"/api/targets/{target}/export.md"
    before = stored_rows(database)
    assert client.get(path).status_code == 401
    denied = client.get(
        path, headers={**other, "X-Owner-Id": USER_A_ID}, params={"owner_id": USER_A_ID}
    )
    missing = client.get(f"/api/targets/{uuid4()}/export.md", headers=other)
    assert denied.status_code == missing.status_code == 404
    assert denied.json() == missing.json() == {"detail": "Analysis target not found."}
    before_export = datetime.now(UTC).replace(microsecond=0)
    response = client.get(path, headers=owner)
    assert response.status_code == 200
    assert response.headers["content-type"] == "text/markdown; charset=utf-8"
    assert (
        response.headers["content-disposition"]
        == 'attachment; filename="source-target-analysis.md"'
    )
    assert "no-store" in response.headers["cache-control"]
    exported = next(
        line.removeprefix("Exported: ")
        for line in response.text.splitlines()
        if line.startswith("Exported: ")
    )
    stamp = datetime.fromisoformat(exported)
    assert stamp.tzinfo == UTC and before_export <= stamp <= datetime.now(UTC)
    assert "    Source target\n" in response.text
    assert "Platform: Google Maps" in response.text
    assert "    https://google.com/maps/place/X" in response.text
    assert "Saved reviews: 0" in response.text
    assert "No ingestion recorded." in response.text
    assert "No saved questions or answers." in response.text
    assert stored_rows(database) == before


def test_export_reads_full_scoped_history_and_current_summary(
    client, database, source_targets
):
    (owner, target), (other, foreign) = source_targets
    base = f"/api/targets/{target}"
    name = "Café <b>Riverside</b>"
    assert client.patch(base, headers=owner, json={"name": name}).status_code == 200
    sibling = client.post(
        "/api/targets",
        headers=owner,
        json={
            "name": "Sibling analysis",
            "source_url": "https://google.com/maps/place/Other",
        },
    ).json()["id"]
    for headers, unrelated in ((owner, sibling), (other, foreign)):
        path = f"/api/targets/{unrelated}"
        assert (
            client.post(
                path + "/questions",
                headers=headers,
                json={"question": "Unrelated question?"},
            ).status_code
            == 200
        )
        assert (
            client.post(
                path + "/ingestions",
                headers=headers,
                json={"csv_text": "rating,review_text\n1,Unrelated review"},
            ).json()["state"]
            == "succeeded"
        )

    # More than both the history endpoint page size and the export fetch batch.
    created = datetime(2026, 1, 1, tzinfo=UTC)
    history = [
        dict(
            id=UUID(int=i),
            target_id=UUID(target),
            created_at=created,
            question=f"Question text {i}",
            answer=f"Saved answer {i}",
            status="answered",
            review_count=7,
        )
        for i in range(1, 132)
    ]
    history[0].update(answer=None, status="no_reviews", review_count=0)
    history[-1].update(
        question="Lines\r\n# Pretend heading",
        answer="Café\n```\n<img src=x>\n![image](url)",
    )
    with database.begin() as conn:
        conn.execute(insert(QuestionExchange), list(reversed(history)))
    assert (
        client.post(
            base + "/ingestions",
            headers=owner,
            json={"csv_text": "rating,review_text\n5,Review A\n3,Review B"},
        ).json()["state"]
        == "succeeded"
    )
    assert (
        client.post(
            base + "/ingestions",
            headers=owner,
            json={"csv_text": "rating,review_text\ninvalid,Rejected"},
        ).json()["state"]
        == "failed"
    )

    response = client.get(base + "/export.md", headers=owner)
    assert response.status_code == 200
    assert (
        unquote(response.headers["content-disposition"].split("UTF-8''")[1])
        == "café-b-riverside-b-analysis.md"
    )
    report = response.text
    assert f"    {name}\n" in report
    assert "Saved reviews: 2" in report and "Average rating: 4.0 / 5" in report
    assert (
        "Latest ingestion: failed" in report
        and "Reviews saved in that run: 0" in report
    )
    assert "Records rejected in that run: 1" in report
    assert report.count("### Question ") == 131
    assert "### Question 1\n\n    Question text 1\n" in report
    assert "### Question 130\n\n    Question text 130\n" in report
    assert "### Question 131\n\n    Lines\n    # Pretend heading" in report
    assert "    Café\n    ```\n    <img src=x>\n    ![image](url)" in report
    assert "No reviews were available when this question was asked." in report
    assert "Outcome: Answered" in report and "Reviews at answer time: 7" in report
    assert "2026-01-01T00:00:00+00:00" in report
    assert "Unrelated" not in report and "Review A" not in report

    assert client.delete(base + "/questions", headers=owner).status_code == 204
    current = client.get(base + "/export.md", headers=owner).text
    assert "No saved questions or answers." in current and "Saved answer" not in current


def test_markdown_read_failure_returns_a_safe_error(client, database, source_targets):
    owner, target = source_targets[0]

    def fail(*_args):
        raise OperationalError("synthetic private diagnostic", None, None)

    event.listen(database, "before_cursor_execute", fail)
    try:
        response = client.get(f"/api/targets/{target}/export.md", headers=owner)
    finally:
        event.remove(database, "before_cursor_execute", fail)
    assert response.status_code == 503
    assert response.json() == {
        "detail": "The analysis could not be exported. Try again."
    }
    assert "content-disposition" not in response.headers


def test_markdown_renders_only_available_saved_evidence_in_citation_order(
    client, database, source_targets, source
):
    (owner, target), (other, foreign) = source_targets
    private = create_target(client, owner, "Another analysis")
    excluded_ids = []
    for headers, unrelated, label in (
        (owner, private, "Other analysis review"),
        (other, foreign, "Other user review"),
    ):
        source.collect.return_value = [{"review_text": label, "rating": 4}]
        assert request_collection(client, headers, unrelated).status_code == 200
        excluded_ids.append(review_rows(client, headers, unrelated)[0]["id"])

    source.collect.return_value = [
        {
            "review_text": "# Original\n<img src=x>",
            "rating": 5,
            "review_date": "2026-11-05",
        },
        {"review_text": "", "rating": 2},
        {"review_text": "Matching but not representative", "rating": 3},
    ]
    assert request_collection(client, owner, target).status_code == 200
    ids = {row["rating"]: row["id"] for row in review_rows(client, owner, target)}
    with database.begin() as conn:
        conn.execute(
            insert(QuestionExchange).values(
                target_id=UUID(target),
                question="What did they report?",
                answer="There are different ratings.",
                status="answered",
                review_count=3,
                evidence_review_ids=[
                    ids[2],
                    *excluded_ids,
                    "malformed",
                    str(uuid4()),
                    ids[5],
                    ids[2],
                ],
                matching_review_ids=[ids[3]],
            )
        )

    response = client.get(f"/api/targets/{target}/export.md", headers=owner)
    assert response.status_code == 200
    evidence = response.text.split("**Supporting reviews**\n\n", 1)[1]
    assert evidence == (
        "Rating: 2 / 5\n\n    Rating only. No written review.\n\n"
        "Rating: 5 / 5 · Published: 2026-11-05\n\n    # Original\n    <img src=x>\n\n"
    )
