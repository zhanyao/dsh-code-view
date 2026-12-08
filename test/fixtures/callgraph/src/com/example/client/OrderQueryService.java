package com.example.client;

/** Calls the Feign client, so endpoint impact can reach a Java caller. */
public class OrderQueryService {

  private final OrderClient orderClient = null;

  public String findBy(long id) {
    return orderClient.getOrder(id);
  }
}
