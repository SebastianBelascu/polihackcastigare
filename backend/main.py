"""Local development entry point; application composition lives in app.main."""

import uvicorn


def main():
    uvicorn.run("app.main:app", host="127.0.0.1", port=8000)


if __name__ == "__main__":
    main()
