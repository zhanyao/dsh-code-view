package com.example.service;

/** Proxy-sensitive annotation fixtures: private targets and self-invocation. */
public class TxService {

  @Transactional
  private void hidden() {
  }

  @Transactional
  public void outer() {
    inner();
    asyncInner();
    cached();
  }

  @Transactional
  public void inner() {
  }

  @Async
  private void fireAndForget() {
  }

  @Async
  public void asyncInner() {
  }

  @Cacheable("x")
  public String cached() {
    return "x";
  }

  @Scheduled(cron = "0 0 * * * ?")
  private void tick() {
  }
}
