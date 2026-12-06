from fastapi import FastAPI

app = FastAPI(title="Integrated Campus Information System")


@app.get("/api/v1/health")
def health():
    return {"status": "ok"}