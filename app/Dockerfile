FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
ENV PYTHONUNBUFFERED=1
EXPOSE 8000
# --timeout-graceful-shutdown: 종료할 때 아직 안 끝난 요청(읽지 않는 SSE 접속 · 처리 중 명령)을 최대 3초만 기다림
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000", "--timeout-graceful-shutdown", "3"]
