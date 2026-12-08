package com.example.service;

/** Transaction fixture: a private proxy target and a self-invocation. */
public class TxService {

  @Transactional
  private void hidden() {
  }

  @Transactional
  public void outer() {
    inner();
  }

  @Transactional
  public void inner() {
  }
}
