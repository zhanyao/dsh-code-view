package com.example.service;

/** A test class that exercises OrderService through a call, not just its name. */
public class OrderServiceTest {

  public void testFind() {
    new OrderService().find(1L);
  }
}
