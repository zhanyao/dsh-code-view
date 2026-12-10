package com.example.service;

/** Calls through the interface, so the implementation's callers are indirect. */
public class PaymentClient {

  private final Payment payment = new PaymentImpl();

  public String checkout(String id) {
    return payment.pay(id);
  }
}
