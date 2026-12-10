package com.example.service;

/** Concrete implementation reached through the Payment interface. */
public class PaymentImpl implements Payment {

  public String pay(String id) {
    return "paid:" + id;
  }
}
