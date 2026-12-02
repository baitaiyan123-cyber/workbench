from types import SimpleNamespace


class FakeStructuredLLM:
    def __init__(self, decision):
        self.decision = decision
        self.calls = 0

    async def ainvoke(self, messages):
        self.calls += 1
        return {
            "parsed": self.decision,
            "raw": SimpleNamespace(
                response_metadata={
                    "token_usage": {
                        "prompt_tokens": 3,
                        "completion_tokens": 2,
                    }
                }
            ),
        }


class FakeChatModel:
    def __init__(self, decision):
        self.structured = FakeStructuredLLM(decision)

    def with_structured_output(self, schema, include_raw=True):
        from agent_observability.agent import AgentDecision

        assert schema is AgentDecision
        assert include_raw is True
        return self.structured


class FakeAsyncClient:
    def __init__(self, response=None, error=None):
        self.response = response
        self.error = error
        self.requests = []
        self.closed = False

    async def get(self, url):
        self.requests.append(url)
        if self.error:
            raise self.error
        return self.response

    async def aclose(self):
        self.closed = True


class FakeResponse:
    def __init__(self, payload, status_code=200):
        self.payload = payload
        self.status_code = status_code

    def raise_for_status(self):
        if self.status_code >= 400:
            raise RuntimeError(f"HTTP {self.status_code}")

    def json(self):
        return self.payload
