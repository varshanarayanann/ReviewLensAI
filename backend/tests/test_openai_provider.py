import json
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest
from openai import APIError, OpenAI
from pydantic import SecretStr

from app.qa import openai_provider
from app.qa.llm import (
    LLMRequest,
    LLMUnavailableError,
    ReplyOutcome,
    ReviewContext,
)


class FakeResponses:
    def __init__(self, output_text: str | None = None, error: Exception | None = None):
        self.output_text = output_text
        self.error = error
        self.arguments = None

    def create(self, **kwargs):
        self.arguments = kwargs
        if self.error is not None:
            raise self.error
        return SimpleNamespace(output_text=self.output_text)


class FakeOpenAI:
    def __init__(self, responses: FakeResponses, **kwargs):
        self.responses = SimpleNamespace(create=responses.create)
        self.kwargs = kwargs


def make_request() -> LLMRequest:
    target_id = uuid4()
    return LLMRequest(
        system_prompt="Use only the supplied reviews.",
        question="What do customers like?",
        reviews=(
            ReviewContext(uuid4(), target_id, 5, "The staff were friendly."),
            ReviewContext(uuid4(), target_id, 2, "The wait was too long."),
        ),
    )


def test_openai_adapter_sends_question_and_reviews_as_json_and_parses_reply(
    monkeypatch: pytest.MonkeyPatch,
):
    request = make_request()
    first, second = request.reviews
    responses = FakeResponses(
        json.dumps(
            {
                "outcome": "answered",
                "answer": "Reviewers praise the friendly staff.",
                "evidence_review_ids": [str(first.review_id)],
                "matching_review_numbers": [2, 1],
            }
        )
    )
    client_options = {}

    def make_client(**kwargs):
        client_options.update(kwargs)
        return FakeOpenAI(responses, **kwargs)

    monkeypatch.setattr(
        openai_provider,
        "OpenAI",
        make_client,
    )

    answer = openai_provider.OpenAIReviewLLM("test-key").complete(request)

    assert client_options == {
        "api_key": "test-key",
        "base_url": None,
        "max_retries": 0,
        "timeout": openai_provider.TIMEOUT_SECONDS,
    }
    sent = responses.arguments
    assert sent["model"] == openai_provider.MODEL
    assert sent["instructions"] == "Use only the supplied reviews."
    assert sent["max_output_tokens"] == openai_provider.MAX_OUTPUT_TOKENS
    assert sent["reasoning"] == {"effort": "low"}
    assert sent["text"] == {"format": {"type": "json_object"}}
    assert sent["store"] is False
    assert json.loads(sent["input"].split("\n", 1)[1]) == {
        "question": "What do customers like?",
        "reviews": [
            {
                "review_number": 1,
                "review_id": str(first.review_id),
                "rating": 5,
                "text": "The staff were friendly.",
            },
            {
                "review_number": 2,
                "review_id": str(second.review_id),
                "rating": 2,
                "text": "The wait was too long.",
            },
        ],
    }
    assert answer.outcome is ReplyOutcome.ANSWERED
    assert answer.text == "Reviewers praise the friendly staff."
    assert answer.evidence_review_ids == (first.review_id,)
    assert answer.matching_review_ids == (second.review_id, first.review_id)


def test_incomplete_provider_response_is_rejected_even_if_json_is_valid(monkeypatch):
    result = SimpleNamespace(
        status="incomplete",
        output_text='{"outcome":"answered","answer":"A partial selection."}',
    )
    monkeypatch.setattr(
        openai_provider,
        "OpenAI",
        lambda **kwargs: SimpleNamespace(
            responses=SimpleNamespace(create=lambda **kwargs: result)
        ),
    )
    with pytest.raises(LLMUnavailableError, match="incomplete response"):
        openai_provider.OpenAIReviewLLM("test-key").complete(make_request())


def test_adapter_uses_configured_compatible_provider(
    monkeypatch: pytest.MonkeyPatch,
):
    responses = FakeResponses(
        '{"outcome":"answered","answer":"Reviewers praise the staff."}'
    )
    client_options = {}
    monkeypatch.setattr(
        openai_provider,
        "OpenAI",
        lambda **kwargs: (
            client_options.update(kwargs) or FakeOpenAI(responses, **kwargs)
        ),
    )

    adapter = openai_provider.OpenAIReviewLLM(
        "test-key",
        base_url="https://api.groq.com/openai/v1",
        model="openai/gpt-oss-120b",
    )
    adapter.complete(make_request())

    assert client_options["base_url"] == "https://api.groq.com/openai/v1"
    assert responses.arguments["model"] == "openai/gpt-oss-120b"


def test_adapter_request_is_accepted_by_the_openai_sdk(
    monkeypatch: pytest.MonkeyPatch,
):
    request_body = {}
    answer_text = '{"outcome":"answered","answer":"Reviewers praise the staff."}'

    def handle(request: httpx.Request) -> httpx.Response:
        request_body.update(json.loads(request.content))
        return httpx.Response(
            200,
            json={
                "id": "resp_test",
                "created_at": 1,
                "model": openai_provider.MODEL,
                "object": "response",
                "output": [
                    {
                        "id": "msg_test",
                        "content": [
                            {
                                "annotations": [],
                                "text": answer_text,
                                "type": "output_text",
                            }
                        ],
                        "role": "assistant",
                        "status": "completed",
                        "type": "message",
                    }
                ],
                "parallel_tool_calls": True,
                "tool_choice": "auto",
                "tools": [],
                "status": "completed",
            },
        )

    http_client = httpx.Client(transport=httpx.MockTransport(handle))
    with OpenAI(api_key="test-key", http_client=http_client) as sdk_client:
        monkeypatch.setattr(openai_provider, "OpenAI", lambda **kwargs: sdk_client)
        answer = openai_provider.OpenAIReviewLLM("test-key").complete(make_request())

    assert request_body["model"] == openai_provider.MODEL
    assert request_body["store"] is False
    assert request_body["text"] == {"format": {"type": "json_object"}}
    assert request_body["reasoning"] == {"effort": "low"}
    assert answer.text == "Reviewers praise the staff."


def test_provider_failure_becomes_safe_unavailable_error(
    monkeypatch: pytest.MonkeyPatch,
):
    error = APIError(
        "sensitive provider details",
        request=httpx.Request("POST", "https://api.openai.com/v1/responses"),
        body=None,
    )
    responses = FakeResponses(error=error)
    monkeypatch.setattr(
        openai_provider,
        "OpenAI",
        lambda **kwargs: FakeOpenAI(responses, **kwargs),
    )

    with pytest.raises(LLMUnavailableError) as exc_info:
        openai_provider.OpenAIReviewLLM("test-key").complete(make_request())

    assert str(exc_info.value) == "LLM provider request failed."
    assert "sensitive provider details" not in str(exc_info.value)


def test_invalid_or_empty_provider_reply_fails_closed(
    monkeypatch: pytest.MonkeyPatch,
):
    responses = FakeResponses("not a JSON answer")
    monkeypatch.setattr(
        openai_provider,
        "OpenAI",
        lambda **kwargs: FakeOpenAI(responses, **kwargs),
    )

    with pytest.raises(LLMUnavailableError):
        openai_provider.OpenAIReviewLLM("test-key").complete(make_request())


def test_missing_provider_text_is_unavailable(
    monkeypatch: pytest.MonkeyPatch,
):
    responses = FakeResponses(None)
    monkeypatch.setattr(
        openai_provider,
        "OpenAI",
        lambda **kwargs: FakeOpenAI(responses, **kwargs),
    )

    with pytest.raises(LLMUnavailableError, match="LLM provider returned no text"):
        openai_provider.OpenAIReviewLLM("test-key").complete(make_request())


def test_input_over_budget_is_rejected_before_provider_call(
    monkeypatch: pytest.MonkeyPatch,
):
    responses = FakeResponses('{"outcome":"answered","answer":"Should not run."}')
    monkeypatch.setattr(
        openai_provider,
        "OpenAI",
        lambda **kwargs: FakeOpenAI(responses, **kwargs),
    )
    request = make_request()
    request = LLMRequest(
        system_prompt="x" * openai_provider.MAX_INPUT_TOKEN_BUDGET,
        question=request.question,
        reviews=request.reviews,
    )

    with pytest.raises(LLMUnavailableError, match="exceeds the OpenAI input budget"):
        openai_provider.OpenAIReviewLLM("test-key").complete(request)

    assert responses.arguments is None


def provider_settings(api_key=None, base_url=None, model=None) -> SimpleNamespace:
    return SimpleNamespace(
        openai_api_key=api_key, llm_base_url=base_url, llm_model=model
    )


def test_manual_evaluation_factory_requires_a_configured_key(
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setattr(openai_provider, "get_settings", provider_settings)

    with pytest.raises(RuntimeError, match="Set OPENAI_API_KEY"):
        openai_provider.create_client()


def test_manual_evaluation_factory_uses_the_configured_key(
    monkeypatch: pytest.MonkeyPatch,
):
    responses = FakeResponses()
    monkeypatch.setattr(
        openai_provider,
        "get_settings",
        lambda: provider_settings(
            SecretStr("test-key"),
            "https://api.groq.com/openai/v1",
            "openai/gpt-oss-120b",
        ),
    )
    monkeypatch.setattr(
        openai_provider,
        "OpenAI",
        lambda **kwargs: FakeOpenAI(responses, **kwargs),
    )

    client = openai_provider.create_client()

    assert isinstance(client, openai_provider.OpenAIReviewLLM)
    assert client._client.kwargs["base_url"] == "https://api.groq.com/openai/v1"
    assert client._model == "openai/gpt-oss-120b"


def test_configured_compatible_provider_receives_requests_and_model(
    monkeypatch: pytest.MonkeyPatch,
):
    sent = {}
    answer_text = '{"outcome":"answered","answer":"Reviewers praise the staff."}'

    def handle(request: httpx.Request) -> httpx.Response:
        sent["url"] = str(request.url)
        sent["body"] = json.loads(request.content)
        return httpx.Response(
            200,
            json={
                "id": "resp_test",
                "created_at": 1,
                "model": "grok-test",
                "object": "response",
                "output": [
                    {
                        "id": "msg_test",
                        "content": [
                            {
                                "annotations": [],
                                "text": answer_text,
                                "type": "output_text",
                            }
                        ],
                        "role": "assistant",
                        "status": "completed",
                        "type": "message",
                    }
                ],
                "parallel_tool_calls": True,
                "tool_choice": "auto",
                "tools": [],
                "status": "completed",
            },
        )

    real_openai = OpenAI
    http_client = httpx.Client(transport=httpx.MockTransport(handle))
    monkeypatch.setattr(
        openai_provider,
        "OpenAI",
        lambda **kwargs: real_openai(**kwargs, http_client=http_client),
    )
    settings = provider_settings(
        SecretStr("xai-test-key"), "https://api.x.ai/v1", "grok-test"
    )

    answer = openai_provider.configured_client(settings).complete(make_request())

    assert sent["url"] == "https://api.x.ai/v1/responses"
    assert sent["body"]["model"] == "grok-test"
    assert sent["body"]["store"] is False
    assert answer.text == "Reviewers praise the staff."
