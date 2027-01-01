# Builds the release binary inside Docker, so Dokku can deploy with `git push`.
FROM rust:1.100.1-alpine AS builder

# git is for the gromnie git dependencies. A C compiler, make and cmake are for
# the bundled SQLite and the TLS crates.
RUN apk add --no-cache cmake gcc git make musl-dev

# The VPS is small, so build with few jobs. The alpine Rust image targets musl,
# and its binaries are static, which is what the runtime image needs.
ENV CARGO_BUILD_JOBS=2
WORKDIR /src

# Build the dependencies first, with a placeholder binary, so that changes to
# the service don't rebuild them.
COPY Cargo.toml Cargo.lock ./
RUN mkdir src && \
    echo > src/lib.rs && \
    echo 'fn main() {}' > src/main.rs && \
    cargo build --release --locked && \
    rm -rf src

COPY . .
# The copied sources can be older than the placeholder's build, so touch them
# to make Cargo build the real program.
RUN find src -type f -exec touch {} + && \
    cargo build --release --locked

# Distroless static, and the owner of the folder with the keys, see the README.
FROM gcr.io/distroless/static-debian12
USER 32767:32767
COPY --from=builder /src/target/release/zefir /zefir
EXPOSE 5000
CMD ["/zefir"]
